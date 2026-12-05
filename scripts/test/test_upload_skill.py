"""Tests for upload_skill.py, against a stand-in skills API (no network, no key).

    scripts/.venv/bin/python -m unittest discover -s scripts/test
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

SCRIPTS = Path(__file__).resolve().parent.parent
UPLOAD = SCRIPTS / "upload_skill.py"
SKILL_MD = (
    "---\nname: status-report-skill\ndescription: Turns an activity log into a daily status report.\n---\n\nReply.\n"
)


def start_skills_api():
    """Records each request as (path, {field: [(filename, bytes)]}) and answers like the skills API."""
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = self.rfile.read(int(self.headers["content-length"]))
            message = BytesParser(policy=HTTP).parsebytes(
                f"content-type: {self.headers['content-type']}\r\n\r\n".encode() + body
            )
            fields = {}
            for part in message.iter_parts():
                fields.setdefault(part.get_param("name", header="content-disposition"), []).append(
                    (part.get_filename(), part.get_payload(decode=True))
                )
            requests.append((self.path, fields))
            if self.path.endswith("/versions"):
                reply = {"id": "1765000000", "created_at": "2026-12-03T00:00:00Z", "description": "d",
                         "name": "status-report-skill", "skill_id": "skill_01test", "type": "skill_version"}
            else:
                reply = {"id": "skill_01test", "created_at": "2026-12-03T00:00:00Z", "display_name": "x",
                         "latest_version_id": "1765000000", "source": {"type": "custom"}, "type": "skill",
                         "updated_at": "2026-12-03T00:00:00Z"}
            data = json.dumps(reply).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, requests


def run_upload(args=(), cwd=None):
    server, requests = start_skills_api()
    env = {**os.environ, "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}", "ANTHROPIC_API_KEY": "test-key"}
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    env["NO_PROXY"] = env["no_proxy"] = "127.0.0.1,localhost"
    try:
        run = subprocess.run(
            [sys.executable, str(UPLOAD), *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=30
        )
    finally:
        server.shutdown()
        server.server_close()
    return run, requests


class UploadSkillTest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.skill = self.tmp / "my-skill"
        self.skill.mkdir()
        (self.skill / "SKILL.md").write_text(SKILL_MD)

    def test_uploads_the_repo_skill_folder_as_a_new_skill(self):
        # Run from elsewhere: the folder is found beside the script, not in the current directory.
        run, requests = run_upload(cwd=self.tmp)
        self.assertEqual(run.returncode, 0, run.stderr)
        [(path, fields)] = requests
        self.assertEqual(path, "/v1/skills")
        self.assertEqual(fields["display_name"], [(None, b"Status Report Generator")])
        expected = (SCRIPTS / "status-report-skill" / "SKILL.md").read_bytes()
        self.assertEqual(fields["files[]"], [("status-report-skill/SKILL.md", expected)])
        self.assertIn("Created skill skill_01test", run.stdout)
        self.assertIn("upload_skill.py skill_01test", run.stdout)

    def test_a_skill_id_adds_a_version_instead(self):
        run, requests = run_upload(["skill_01test", "--dir", str(self.skill)])
        self.assertEqual(run.returncode, 0, run.stderr)
        [(path, fields)] = requests
        self.assertEqual(path, "/v1/skills/skill_01test/versions")
        self.assertNotIn("display_name", fields)
        self.assertEqual(fields["files[]"], [("my-skill/SKILL.md", SKILL_MD.encode())])
        self.assertIn("Added version 1765000000 to skill skill_01test", run.stdout)

    def test_display_name_can_be_changed(self):
        run, requests = run_upload(["--dir", str(self.skill), "--display-name", "Daily report"])
        self.assertEqual(requests[0][1]["display_name"], [(None, b"Daily report")])

    def test_uploads_subfolders_but_not_hidden_files_or_caches(self):
        (self.skill / "examples").mkdir()
        (self.skill / "examples" / "good.md").write_text("example")
        (self.skill / ".DS_Store").write_bytes(b"junk")
        (self.skill / ".env").write_text("ANTHROPIC_API_KEY=secret")
        (self.skill / ".git").mkdir()
        (self.skill / ".git" / "config").write_text("x")
        (self.skill / "__pycache__").mkdir()
        (self.skill / "__pycache__" / "a.pyc").write_bytes(b"x")
        run, requests = run_upload(["--dir", str(self.skill)])
        self.assertEqual(run.returncode, 0, run.stderr)
        names = sorted(name for name, _ in requests[0][1]["files[]"])
        self.assertEqual(names, ["my-skill/SKILL.md", "my-skill/examples/good.md"])
        self.assertNotIn("secret", run.stdout)

    def test_a_bad_skill_md_is_not_uploaded(self):
        cases = {
            "missing": None,
            "no frontmatter": "# Status report\n",
            "bad name": SKILL_MD.replace("status-report-skill", "Status Report"),
            "no description": "---\nname: status-report\n---\n\nReply.\n",
            "long description": SKILL_MD.replace("Turns an", "x" * 1025),
        }
        messages = {
            "missing": "is missing",
            "no frontmatter": "must start with frontmatter",
            "bad name": "lowercase letters, digits or hyphens",
            "no description": "description is missing",
            "long description": "the limit is 1024",
        }
        for case, text in cases.items():
            with self.subTest(case=case):
                if text is None:
                    (self.skill / "SKILL.md").unlink(missing_ok=True)
                else:
                    (self.skill / "SKILL.md").write_text(text)
                run, requests = run_upload(["--dir", str(self.skill)])
                self.assertEqual(run.returncode, 1)
                self.assertIn("Not uploaded:", run.stderr)
                self.assertIn(messages[case], run.stderr)
                self.assertEqual(requests, [])

    def test_a_description_of_exactly_1024_characters_is_accepted(self):
        (self.skill / "SKILL.md").write_text(SKILL_MD.replace(
            "Turns an activity log into a daily status report.", "x" * 1024))
        run, requests = run_upload(["--dir", str(self.skill)])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
