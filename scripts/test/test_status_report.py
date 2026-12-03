"""Tests for status_report.py, against the stand-in Claude API (no network, no key).

    scripts/.venv/bin/python -m unittest discover -s scripts/test
"""

import tempfile
import unittest
from pathlib import Path

from claude_stand_in import run_script

STATUS_REPORT = Path(__file__).resolve().parent.parent / "status_report.py"
SKILL = {"STATUS_REPORT_SKILL_ID": "skill_01test"}
LOG = "09:00 Wrote tests\n11:00 Waiting on review"
REPORT = {"stop": "end_turn", "text": "Done: 09:00 Wrote tests."}


def ran(name, command, i=1):
    return {"type": "server_tool_use", "id": f"srvtoolu_{i}", "name": name, "input": {"command": command}}


def run_report(steps, args=(), stdin="", env=SKILL):
    return run_script(STATUS_REPORT, steps, args=args, stdin=stdin, env=env)


class StatusReportTest(unittest.TestCase):
    def test_request_settings(self):
        run, requests = run_report([REPORT], stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        body = requests[0]
        self.assertEqual(body["model"], "claude-opus-5-5")
        self.assertEqual(body["max_tokens"], 16000)
        self.assertEqual(
            body["container"], {"skills": [{"type": "custom", "skill_id": "skill_01test", "version": "latest"}]}
        )
        self.assertEqual(body["tools"], [{"type": "code_execution_20260521", "name": "code_execution"}])
        self.assertIn("code-execution-2025-08-25", requests.headers[0]["anthropic-beta"])
        self.assertEqual(
            body["messages"],
            [{"role": "user", "content": f"Generate the daily status report from this activity log:\n\n{LOG}"}],
        )

    def test_prints_only_the_report_on_stdout(self):
        steps = [
            {
                "stop": "end_turn",
                "content": [
                    ran("bash_code_execution", "cat /skills/status-report-skill/SKILL.md"),
                    {"type": "text", "text": "**Done**\n- 09:00 Wrote tests\n"},
                    {"type": "text", "text": "**Blockers**\n- 11:00 Waiting on review"},
                ],
            }
        ]
        run, requests = run_report(steps, stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(run.stdout, "**Done**\n- 09:00 Wrote tests\n**Blockers**\n- 11:00 Waiting on review\n")
        self.assertIn("Ran: bash_code_execution", run.stderr)

    def test_reads_the_log_from_a_file(self):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as log:
            log.write("08:00 From a file")
        self.addCleanup(Path(log.name).unlink)
        run, requests = run_report([REPORT], args=[log.name])
        self.assertTrue(requests[0]["messages"][0]["content"].endswith("\n\n08:00 From a file"))

    def test_uses_the_sample_log_when_given_none(self):
        run, requests = run_report([REPORT], stdin="")
        self.assertIn("using a sample log", run.stderr)
        self.assertIn("15:30 Waiting on legal review of MSA", requests[0]["messages"][0]["content"])

    def test_needs_a_skill_id(self):
        run, requests = run_report([REPORT], stdin=LOG, env={"STATUS_REPORT_SKILL_ID": "  "})
        self.assertEqual(run.returncode, 1)
        self.assertIn("Set STATUS_REPORT_SKILL_ID", run.stderr)
        self.assertEqual(len(requests), 0)

    def test_continues_after_pause_turn_in_the_same_container(self):
        first = [ran("bash_code_execution", "ls /skills", 1), {"type": "text", "text": "Reading the skill. "}]
        second = [{"type": "text", "text": "Done: 09:00 Wrote tests."}]
        steps = [
            {"stop": "pause_turn", "content": first, "container": "container_01"},
            {"stop": "end_turn", "content": second, "container": "container_01"},
        ]
        run, requests = run_report(steps, stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(len(requests), 2)
        resent = requests[1]
        # No extra "continue" message: the question, then the paused turn as it was.
        self.assertEqual([m["role"] for m in resent["messages"]], ["user", "assistant"])
        self.assertEqual(resent["messages"][1]["content"], first)
        self.assertEqual(resent["container"]["id"], "container_01")
        self.assertEqual(resent["container"]["skills"][0]["skill_id"], "skill_01test")
        # Text from before and after the pause.
        self.assertEqual(run.stdout, "Reading the skill. Done: 09:00 Wrote tests.\n")

    def test_a_second_pause_resends_the_whole_turn_so_far(self):
        a = [ran("bash_code_execution", "ls", 1)]
        b = [ran("bash_code_execution", "cat SKILL.md", 2)]
        steps = [
            {"stop": "pause_turn", "content": a},
            {"stop": "pause_turn", "content": b},
            {"stop": "end_turn", "content": [{"type": "text", "text": "Report"}]},
        ]
        run, requests = run_report(steps, stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(requests[2]["messages"][1]["content"], a + b)
        self.assertNotIn("id", requests[1]["container"])  # no container id came back

    def test_gives_up_if_it_keeps_pausing(self):
        run, requests = run_report([{"stop": "pause_turn", "content": [ran("bash_code_execution", "ls")]}], stdin=LOG)
        self.assertEqual(run.returncode, 1)
        self.assertIn("Still paused after 5 requests.", run.stderr)
        self.assertEqual(len(requests), 5)

    def test_other_stop_reasons_stop_without_resending(self):
        for stop in ("max_tokens", "refusal"):
            with self.subTest(stop=stop):
                run, requests = run_report([{"stop": stop, "text": "Partial"}], stdin=LOG)
                self.assertEqual(run.returncode, 1)
                self.assertIn(f"Stopped early: {stop}", run.stderr)
                self.assertNotIn("Partial", run.stdout)
                self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
