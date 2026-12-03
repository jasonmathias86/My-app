"""Turn an activity log into a daily status report with your status-report skill.

Claude (Claude Opus 5.5) runs the skill uploaded by upload_skill.py in a
code-execution container. The report goes to stdout; what Claude ran in
the container goes to stderr.

Run from scripts/ (Python 3.10 or later):

    .venv/bin/python upload_skill.py         # once: prints the skill id
    .venv/bin/python status_report.py        # a sample log
    .venv/bin/python status_report.py log.txt
    cat log.txt | .venv/bin/python status_report.py

Set STATUS_REPORT_SKILL_ID to that id, in your shell or in .env.local beside
this file (git ignores it), along with ANTHROPIC_API_KEY unless you use
`ant auth login`. Variables exported in your shell win over .env.local.
Tests: test/test_status_report.py.
"""

import os
import sys
from pathlib import Path

import anthropic
from dotenv import load_dotenv

MODEL = "claude-opus-5-5"
MAX_REQUESTS = 5  # the first request plus up to four pause_turn continuations

SAMPLE_LOG = """09:12 Refactored proposal sidebar
10:45 Kickoff meeting with Riverside Pavilion stakeholders
14:02 Added fact-check route
15:30 Waiting on legal review of MSA"""


def read_log(argv: list[str]) -> str:
    if argv:
        return Path(argv[0]).read_text(encoding="utf-8")
    if not sys.stdin.isatty():
        piped = sys.stdin.read()
        if piped.strip():
            return piped
    print("(No log given: using a sample log.)", file=sys.stderr)
    return SAMPLE_LOG


def main(argv: list[str]) -> int:
    skill_id = os.environ.get("STATUS_REPORT_SKILL_ID", "").strip()
    if not skill_id:
        print(
            "Set STATUS_REPORT_SKILL_ID to your skill's id (upload_skill.py prints it), "
            "in your shell or in .env.local.",
            file=sys.stderr,
        )
        return 1
    log = read_log(argv)

    client = anthropic.Anthropic()
    question = f"Generate the daily status report from this activity log:\n\n{log}"
    messages = [{"role": "user", "content": question}]
    container = {"skills": [{"type": "custom", "skill_id": skill_id, "version": "latest"}]}

    turn = []  # everything Claude has produced so far, across pauses
    for _ in range(MAX_REQUESTS):
        response = client.beta.messages.create(
            model=MODEL,
            max_tokens=16000,  # thinking, the skill's code and the report all count
            betas=["code-execution-2025-08-25"],
            container=container,
            tools=[{"type": "code_execution_20260521", "name": "code_execution"}],
            messages=messages,
        )
        turn += response.content
        for block in response.content:
            if block.type == "server_tool_use":
                print(f"Ran: {block.name} {block.input}", file=sys.stderr)

        if response.stop_reason == "end_turn":
            print("".join(block.text for block in turn if block.type == "text"))
            return 0

        if response.stop_reason != "pause_turn":
            print(f"Stopped early: {response.stop_reason}", file=sys.stderr)
            return 1

        # The server paused its code-execution loop. Send the turn so far
        # back, in the same container, and it carries on; no "continue" message.
        messages = [{"role": "user", "content": question}, {"role": "assistant", "content": turn}]
        if response.container:
            container = {**container, "id": response.container.id}

    print(f"Still paused after {MAX_REQUESTS} requests.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    load_dotenv(Path(__file__).with_name(".env.local"))  # doesn't override variables already set
    sys.exit(main(sys.argv[1:]))
