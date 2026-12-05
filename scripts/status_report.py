"""Turn an activity log into a daily status report with your status-report skill.

Claude (Claude Opus 5.5) runs the skill uploaded by upload_skill.py in a
code-execution container and answers in JSON (structured output): done,
blockers, a two-sentence summary, the log entry that shows the top risk
(quoted first, so the risk rests on it), the top risk and a status
(on_track, at_risk or delayed). It warns if the quote isn't in the log. The JSON goes to stdout, so it can be piped to jq; what
Claude ran in the container goes to stderr.

Run from scripts/ (Python 3.10 or later):

    .venv/bin/python upload_skill.py         # once: prints the skill id
    .venv/bin/python status_report.py        # a sample log
    .venv/bin/python status_report.py log.txt
    cat log.txt | .venv/bin/python status_report.py

    # Run every case in test/golden.json and compare with what it expects.
    # Each case is a billed request (more if the container pauses).
    .venv/bin/python status_report.py --check test/golden.json
    # Only the smoke cases (one per category), as CI runs them, saving the
    # results as JSON and as a pull-request comment.
    .venv/bin/python status_report.py --check test/golden.json --smoke \\
        --output results.json --comment comment.md

Set STATUS_REPORT_SKILL_ID to that id, in your shell or in .env.local beside
this file (git ignores it), along with ANTHROPIC_API_KEY unless you use
`ant auth login`. Variables exported in your shell win over .env.local.
Tests: test/test_status_report.py.
"""

import argparse
import json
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

ENTRY = {
    "type": "object",
    "properties": {
        "time": {"type": "string", "description": "The entry's time as written in the log, e.g. 09:12"},
        "entry": {"type": "string"},
    },
    "required": ["time", "entry"],
    "additionalProperties": False,
}

REPORT_SCHEMA = {
    "type": "object",
    "properties": {
        "done": {"type": "array", "items": ENTRY, "description": "Entries that were completed"},
        "blockers": {
            "type": "array",
            "items": ENTRY,
            "description": "Entries that are waiting on someone or something; empty if none",
        },
        "summary": {"type": "string", "description": "Two sentences"},
        # Before top_risk, so the evidence is found before the risk is named.
        "top_risk_source": {
            "anyOf": [{"type": "string"}, {"type": "null"}],
            "description": (
                "Quote, word for word, the log entry that shows the top risk. "
                "null if no entry shows a risk."
            ),
        },
        "top_risk": {
            "anyOf": [{"type": "string"}, {"type": "null"}],
            "description": (
                "The one thing most likely to cause a delay, as stated in top_risk_source. "
                "null when top_risk_source is null. A routine or reassuring note "
                "(e.g. 'no issues expected') is not a risk."
            ),
        },
        "status": {
            "type": "string",
            "enum": ["on_track", "at_risk", "delayed"],
            "description": (
                "on_track: no blockers. at_risk: something is blocked but nothing is late yet. "
                "delayed: the log says work is already late or a deadline was missed."
            ),
        },
    },
    "required": ["done", "blockers", "summary", "top_risk_source", "top_risk", "status"],
    "additionalProperties": False,
}


class ReportError(Exception):
    """The report couldn't be produced; the message says why."""


def read_log(path: str | None) -> str:
    if path:
        return Path(path).read_text(encoding="utf-8")
    if not sys.stdin.isatty():
        piped = sys.stdin.read()
        if piped.strip():
            return piped
    print("(No log given: using a sample log.)", file=sys.stderr)
    return SAMPLE_LOG


def final_text(content: list) -> str:
    """The text after Claude's last tool call in the final response: the report itself,
    not notes made along the way (including ones before a pause)."""
    trailing = []
    for block in content:
        if block.type == "text":
            trailing.append(block.text)
        else:
            trailing = []
    return "".join(trailing)


def generate_report(client: anthropic.Anthropic, skill_id: str, log: str) -> dict:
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
            output_config={"format": {"type": "json_schema", "schema": REPORT_SCHEMA}},
            messages=messages,
        )
        turn += response.content
        for block in response.content:
            if block.type == "server_tool_use":
                print(f"Ran: {block.name} {block.input}", file=sys.stderr)

        if response.stop_reason == "end_turn":
            try:
                return json.loads(final_text(response.content))
            except json.JSONDecodeError:
                raise ReportError("The report wasn't valid JSON.") from None

        if response.stop_reason != "pause_turn":
            raise ReportError(f"Stopped early: {response.stop_reason}")

        # The server paused its code-execution loop. Send the turn so far
        # back, in the same container, and it carries on; no "continue" message.
        messages = [{"role": "user", "content": question}, {"role": "assistant", "content": turn}]
        if response.container:
            container = {**container, "id": response.container.id}

    raise ReportError(f"Still paused after {MAX_REQUESTS} requests.")


def normalized(text: str) -> str:
    return " ".join(text.lower().split())


def unsupported_risk(report: dict, log: str) -> str | None:
    """Why the top risk isn't backed by the log, or None if it is (or there's no risk)."""
    source, risk = report["top_risk_source"], report["top_risk"]
    if source is None and risk is not None:
        return "top_risk is set but top_risk_source is null"
    if source is not None and risk is None:
        return "top_risk_source is set but top_risk is null"
    if source is not None and normalized(source) not in normalized(log):
        return f"top_risk_source {source!r} isn't in the log"
    return None


def differences(report: dict, expected: dict, log: str) -> list[tuple[str, str]]:
    """How a report differs from a golden case's expectations, as (field, problem) pairs;
    empty if it matches."""
    problems = []
    for field in ("done", "blockers"):
        got = sorted(item["time"] for item in report[field])
        if got != sorted(expected[field]):
            problems.append((field, f"{field} has {got or 'nothing'}, expected {sorted(expected[field]) or 'nothing'}"))
    if report["status"] != expected["status"]:
        problems.append(("status", f"status is {report['status']}, expected {expected['status']}"))
    keywords = expected["top_risk_keywords"]
    risk = report["top_risk"]
    if not keywords and risk is not None:
        problems.append(("top_risk", f"top_risk is {risk!r}, expected null"))
    elif keywords and not (risk and any(k.lower() in risk.lower() for k in keywords)):
        problems.append(("top_risk", f"top_risk is {risk!r}, expected a mention of {' or '.join(keywords)}"))
    unsupported = unsupported_risk(report, log)
    if unsupported:
        problems.append(("top_risk_source", unsupported))
    return problems


def check(
    client: anthropic.Anthropic,
    skill_id: str,
    golden_path: str,
    smoke: bool = False,
    output: str | None = None,
    comment: str | None = None,
) -> int:
    """Run the golden cases (only those marked smoke, with smoke=True) and compare.
    Every case must pass. output saves the results as JSON; comment writes them as
    Markdown for a pull request."""
    cases = json.loads(Path(golden_path).read_text(encoding="utf-8"))
    if smoke:
        cases = [case for case in cases if case.get("smoke")]
    # Per category: how many cases, how many failed, and how often each field failed.
    # A score counts failures; this shows where they cluster.
    by_category: dict[str, dict] = {}
    results = []
    for case in cases:
        label = f"{case['id']} ({case['category']})"
        tally = by_category.setdefault(case["category"], {"cases": 0, "failed": 0, "fields": {}})
        tally["cases"] += 1
        try:
            problems = differences(generate_report(client, skill_id, case["log"]), case["expected"], case["log"])
        except ReportError as error:
            problems = [("no report", str(error))]
        results.append(
            {
                "id": case["id"],
                "category": case["category"],
                "passed": not problems,
                "problems": [{"field": field, "problem": problem} for field, problem in problems],
            }
        )
        if problems:
            tally["failed"] += 1
            for field, _ in problems:
                tally["fields"][field] = tally["fields"].get(field, 0) + 1
            print(f"FAIL {label}: " + "; ".join(problem for _, problem in problems))
        else:
            print(f"PASS {label}")

    failed = sum(tally["failed"] for tally in by_category.values())
    print(f"\n{'Category':<18}{'Cases':>6}{'Failed':>8}  Fields that failed")
    for category, tally in by_category.items():
        fields = ", ".join(f"{field} ({n})" for field, n in tally["fields"].items())
        print(f"{category:<18}{tally['cases']:>6}{tally['failed']:>8}  {fields}".rstrip())
    print(f"\n{len(cases) - failed} of {len(cases)} cases passed.")

    summary = {
        "passed": failed == 0,
        "cases_passed": len(cases) - failed,
        "cases": len(cases),
        "results": results,
        "categories": by_category,
    }
    if output:
        Path(output).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    if comment:
        Path(comment).write_text(markdown(summary, smoke), encoding="utf-8")
    return 0 if failed == 0 else 1


def markdown(summary: dict, smoke: bool) -> str:
    """The results as a pull-request comment."""

    def cell(text: str) -> str:
        return text.replace("|", "\\|").replace("\n", " ")

    mark = "✅" if summary["passed"] else "❌"
    lines = [
        f"### {mark} Status report {'smoke ' if smoke else ''}eval: "
        f"{summary['cases_passed']} of {summary['cases']} cases passed",
        "",
        "Every case must pass." if summary["passed"] else "Every case must pass, so this check fails.",
        "",
        "| Case | Category | Result |",
        "|---|---|---|",
    ]
    for result in summary["results"]:
        outcome = "pass" if result["passed"] else "; ".join(p["problem"] for p in result["problems"])
        lines.append(f"| `{result['id']}` | {result['category']} | {cell(outcome)} |")
    lines += [
        "",
        "The eval ran this pull request's `status_report.py` and golden cases against the uploaded "
        "skill, not this pull request's `SKILL.md`. To test a `SKILL.md` change, upload it as a new "
        "version first (`upload_skill.py skill_01...`).",
    ]
    return "\n".join(lines) + "\n"


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Turn an activity log into a daily status report.")
    parser.add_argument("log", nargs="?", help="the log file (default: piped input, or a sample log)")
    parser.add_argument("--check", metavar="GOLDEN", help="run each case in this golden file and compare")
    parser.add_argument("--smoke", action="store_true", help="with --check: only the cases marked smoke")
    parser.add_argument("--output", metavar="FILE", help="with --check: save the results as JSON")
    parser.add_argument("--comment", metavar="FILE", help="with --check: write the results as Markdown")
    args = parser.parse_args(argv)
    if not args.check and (args.smoke or args.output or args.comment):
        parser.error("--smoke, --output and --comment go with --check")

    skill_id = os.environ.get("STATUS_REPORT_SKILL_ID", "").strip()
    if not skill_id:
        print(
            "Set STATUS_REPORT_SKILL_ID to your skill's id (upload_skill.py prints it), "
            "in your shell or in .env.local.",
            file=sys.stderr,
        )
        return 1

    client = anthropic.Anthropic()
    if args.check:
        return check(client, skill_id, args.check, smoke=args.smoke, output=args.output, comment=args.comment)

    log = read_log(args.log)
    try:
        report = generate_report(client, skill_id, log)
    except ReportError as error:
        print(error, file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2, ensure_ascii=False))
    # The schema guarantees the fields, not that they agree with each other.
    if report["status"] == "on_track" and report["blockers"]:
        print("Note: status is on_track although there are blockers.", file=sys.stderr)
    unsupported = unsupported_risk(report, log)
    if unsupported:
        print(f"Note: {unsupported}.", file=sys.stderr)
    return 0


if __name__ == "__main__":
    load_dotenv(Path(__file__).with_name(".env.local"))  # doesn't override variables already set
    sys.exit(main(sys.argv[1:]))
