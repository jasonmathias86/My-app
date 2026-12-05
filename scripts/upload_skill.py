"""Upload a skill folder (a SKILL.md plus any other files) to Anthropic.

First upload, which creates the skill and prints its id:

    .venv/bin/python upload_skill.py

After you change the folder, add a new version to that skill instead of
creating a second one with the same name:

    .venv/bin/python upload_skill.py skill_01...

--dir picks another folder (default: status-report-skill beside this file).
Everything in the folder is uploaded except hidden files (.DS_Store, .env,
...) and __pycache__, so keep secrets out of it.

Credentials: `ant auth login`, or ANTHROPIC_API_KEY in .env.local beside
this file (git ignores it). A key exported in your shell wins over both.
Tests: test/test_upload_skill.py.
"""

import argparse
import re
import sys
from pathlib import Path

import anthropic
from anthropic.lib import files_from_dir
from dotenv import load_dotenv

HERE = Path(__file__).resolve().parent
DEFAULT_DIR = HERE / "status-report-skill"

NAME_FORMAT = re.compile(r"[a-z0-9-]{1,64}")


def check_skill_md(folder: Path) -> str:
    """Check SKILL.md before uploading; returns the skill's name."""
    skill_md = folder / "SKILL.md"
    if not skill_md.is_file():
        raise ValueError(f"{skill_md} is missing: every skill needs one")
    match = re.match(r"---\n(.*?)\n---\n", skill_md.read_text(encoding="utf-8"), re.DOTALL)
    if not match:
        raise ValueError("SKILL.md must start with frontmatter between --- lines")
    fields = dict(line.split(":", 1) for line in match[1].splitlines() if ":" in line)
    name = fields.get("name", "").strip()
    description = fields.get("description", "").strip()
    if not NAME_FORMAT.fullmatch(name):
        raise ValueError(f"name '{name}' must be 1-64 lowercase letters, digits or hyphens")
    if not description:
        raise ValueError("description is missing: Claude uses it to decide when to load the skill")
    if len(description) > 1024:
        raise ValueError(f"description is {len(description)} characters; the limit is 1024")
    return name


def skill_files(folder: Path) -> list:
    """The folder's files as (path, bytes), paths starting with the folder name."""
    files = files_from_dir(folder)
    return [
        (path, data)
        for path, data in files
        if not any(part.startswith(".") or part == "__pycache__" for part in path.split("/"))
    ]


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Upload a skill folder to Anthropic.")
    parser.add_argument("skill_id", nargs="?", help="add a version to this skill instead of creating a new one")
    parser.add_argument("--dir", type=Path, default=DEFAULT_DIR, help="the skill folder (default: %(default)s)")
    parser.add_argument(
        "--display-name", default="Status Report Generator", help="the name shown in the Console (new skills only)"
    )
    args = parser.parse_args(argv)

    folder = args.dir.resolve()
    try:
        name = check_skill_md(folder)
    except ValueError as error:
        print(f"Not uploaded: {error}", file=sys.stderr)
        return 1
    files = skill_files(folder)
    for path, data in files:
        print(f"  {path} ({len(data)} bytes)")

    client = anthropic.Anthropic()
    if args.skill_id:
        version = client.skills.versions.create(args.skill_id, files=files)
        print(f"Added version {version.id} to skill {args.skill_id} ({name}).")
    else:
        skill = client.skills.create(display_name=args.display_name, files=files)
        print(f"Created skill {skill.id} ({args.display_name}).")
        print(f"Next time, add a version instead: upload_skill.py {skill.id}")
    return 0


if __name__ == "__main__":
    load_dotenv(HERE / ".env.local")  # doesn't override variables already set in your shell
    sys.exit(main(sys.argv[1:]))
