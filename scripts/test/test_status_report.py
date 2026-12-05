"""Tests for status_report.py, against the stand-in Claude API (no network, no key).

    scripts/.venv/bin/python -m unittest discover -s scripts/test
"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from claude_stand_in import run_script

STATUS_REPORT = Path(__file__).resolve().parent.parent / "status_report.py"
GOLDEN = Path(__file__).resolve().parent / "golden.json"
SKILL = {"STATUS_REPORT_SKILL_ID": "skill_01test"}
LOG = "09:00 Wrote tests\n11:00 Waiting on review"
REPORT_JSON = {
    "done": [{"time": "09:00", "entry": "Wrote tests"}],
    "blockers": [{"time": "11:00", "entry": "Waiting on review"}],
    "summary": "Tests are written. Review is pending.",
    "top_risk_source": "11:00 Waiting on review",
    "top_risk": "The review may not happen today.",
    "status": "at_risk",
}
REPORT = {"stop": "end_turn", "text": json.dumps(REPORT_JSON)}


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
        output_format = body["output_config"]["format"]
        self.assertEqual(output_format["type"], "json_schema")
        schema = output_format["schema"]
        self.assertEqual(schema["required"], ["done", "blockers", "summary", "top_risk_source", "top_risk", "status"])
        # The quote comes before the risk, so the evidence is found first.
        names = list(schema["properties"])
        self.assertLess(names.index("top_risk_source"), names.index("top_risk"))
        self.assertEqual(schema["properties"]["top_risk_source"]["anyOf"], [{"type": "string"}, {"type": "null"}])
        self.assertIn("reassuring note", schema["properties"]["top_risk"]["description"])
        self.assertEqual(schema["properties"]["status"]["enum"], ["on_track", "at_risk", "delayed"])
        self.assertEqual(schema["properties"]["top_risk"]["anyOf"], [{"type": "string"}, {"type": "null"}])
        self.assertEqual(schema["properties"]["done"]["items"]["required"], ["time", "entry"])
        # Structured outputs need additionalProperties: false on every object.
        self.assertIs(schema["additionalProperties"], False)
        self.assertIs(schema["properties"]["blockers"]["items"]["additionalProperties"], False)
        self.assertEqual(
            body["messages"],
            [{"role": "user", "content": f"Generate the daily status report from this activity log:\n\n{LOG}"}],
        )

    def test_prints_only_the_report_as_json_on_stdout(self):
        report = json.dumps(REPORT_JSON)
        steps = [
            {
                "stop": "end_turn",
                "content": [
                    {"type": "text", "text": "Reading the skill first."},
                    ran("bash_code_execution", "cat /skills/status-report-skill/SKILL.md"),
                    # The JSON can arrive in more than one text block.
                    {"type": "text", "text": report[:40]},
                    {"type": "text", "text": report[40:]},
                ],
            }
        ]
        run, requests = run_report(steps, stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        # Only the report, pretty-printed: the note before the tool call isn't part of it.
        self.assertEqual(run.stdout, json.dumps(REPORT_JSON, indent=2) + "\n")
        self.assertIn("Ran: bash_code_execution", run.stderr)
        self.assertNotIn("Note:", run.stderr)

    def test_warns_when_the_quoted_risk_is_not_in_the_log(self):
        cases = {
            "invented": ({"top_risk_source": "11:00 Waiting on legal"}, "top_risk_source '11:00 Waiting on legal' isn't in the log"),
            "risk with no quote": ({"top_risk_source": None}, "top_risk is set but top_risk_source is null"),
            "quote with no risk": ({"top_risk": None}, "top_risk_source is set but top_risk is null"),
        }
        for name, (changes, note) in cases.items():
            with self.subTest(name):
                report = {**REPORT_JSON, **changes}
                run, requests = run_report([{"stop": "end_turn", "text": json.dumps(report)}], stdin=LOG)
                self.assertEqual(run.returncode, 0, run.stderr)
                self.assertEqual(json.loads(run.stdout), report)
                self.assertIn(f"Note: {note}.", run.stderr)

    def test_a_quote_matches_the_log_ignoring_case_and_spacing(self):
        report = {**REPORT_JSON, "top_risk_source": "waiting  ON review"}
        run, requests = run_report([{"stop": "end_turn", "text": json.dumps(report)}], stdin=LOG)
        self.assertNotIn("Note:", run.stderr)

    def test_a_reply_that_is_not_json_is_an_error(self):
        run, requests = run_report([{"stop": "end_turn", "text": "Done: 09:00 Wrote tests."}], stdin=LOG)
        self.assertEqual(run.returncode, 1)
        self.assertIn("The report wasn't valid JSON.", run.stderr)
        self.assertEqual(run.stdout, "")

    def test_warns_when_on_track_disagrees_with_the_blockers(self):
        report = {**REPORT_JSON, "status": "on_track"}
        run, requests = run_report([{"stop": "end_turn", "text": json.dumps(report)}], stdin=LOG)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(json.loads(run.stdout), report)
        self.assertIn("Note: status is on_track although there are blockers.", run.stderr)

    def test_no_warning_when_on_track_with_no_blockers(self):
        report = {**REPORT_JSON, "blockers": [], "top_risk_source": None, "top_risk": None, "status": "on_track"}
        run, requests = run_report([{"stop": "end_turn", "text": json.dumps(report)}], stdin=LOG)
        self.assertEqual(json.loads(run.stdout), report)
        self.assertNotIn("Note:", run.stderr)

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
        second = [{"type": "text", "text": json.dumps(REPORT_JSON)}]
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
        # The report from after the pause, without the note from before it.
        self.assertEqual(json.loads(run.stdout), REPORT_JSON)

    def test_a_second_pause_resends_the_whole_turn_so_far(self):
        a = [ran("bash_code_execution", "ls", 1)]
        b = [ran("bash_code_execution", "cat SKILL.md", 2)]
        steps = [
            {"stop": "pause_turn", "content": a},
            {"stop": "pause_turn", "content": b},
            REPORT,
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



def golden_cases():
    return json.loads(GOLDEN.read_text(encoding="utf-8"))


def matching_report(case, **changes):
    """A report that meets a golden case's expectations, with any fields changed."""
    expected = case["expected"]
    keywords = expected["top_risk_keywords"]
    # The log line that names the first keyword is the quote behind the risk.
    source = next((l for l in case["log"].splitlines() if keywords and keywords[0].lower() in l.lower()), None)
    report = {
        "done": [{"time": t, "entry": "x"} for t in expected["done"]],
        "blockers": [{"time": t, "entry": "x"} for t in expected["blockers"]],
        "summary": "One. Two.",
        "top_risk_source": source,
        "top_risk": f"The {keywords[0].upper()} may slip." if keywords else None,
        "status": expected["status"],
    }
    return {"stop": "end_turn", "text": json.dumps({**report, **changes})}


def table(stdout):
    """The --check summary table as {category: [cases, failed, fields that failed]}."""
    lines = stdout.splitlines()
    start = next(i for i, line in enumerate(lines) if line.startswith("Category"))
    rows = {}
    for line in lines[start + 1 :]:
        if not line.strip():
            break
        category, cases, failed, *fields = line.split(None, 3)
        rows[category] = [cases, failed, fields[0] if fields else ""]
    return rows


class GoldenFileTest(unittest.TestCase):
    """golden.json itself: a broken case would make --check pass or fail for the wrong reason."""

    def test_every_case_is_well_formed(self):
        cases = golden_cases()
        self.assertEqual(len({case["id"] for case in cases}), len(cases), "ids must be unique")
        for case in cases:
            with self.subTest(case=case["id"]):
                self.assertEqual(set(case) - {"smoke"}, {"id", "category", "log", "expected"})
                self.assertIn(case.get("smoke", True), [True], "smoke is true or left out")
                expected = case["expected"]
                self.assertEqual(set(expected), {"done", "blockers", "status", "top_risk_keywords"})
                self.assertIn(expected["status"], ["on_track", "at_risk", "delayed"])
                # Every log entry is expected under exactly one of done and blockers.
                times = [line.split(" ", 1)[0] for line in case["log"].splitlines()]
                self.assertEqual(sorted(expected["done"] + expected["blockers"]), sorted(times))
                # On track exactly when nothing is blocked, and a blocker is always a risk.
                # A risk with no blocker is allowed: that's what missing_risk cases test.
                self.assertEqual(expected["status"] == "on_track", not expected["blockers"])
                if expected["blockers"]:
                    self.assertTrue(expected["top_risk_keywords"])

    def test_smoke_cases_cover_each_category_once(self):
        cases = golden_cases()
        smoke = [case["category"] for case in cases if case.get("smoke")]
        self.assertEqual(sorted(smoke), sorted({case["category"] for case in cases}))

    def test_covers_the_categories(self):
        categories = {case["category"] for case in golden_cases()}
        self.assertTrue({"typical", "multi_project", "missed_deadline", "missing_risk"} <= categories, categories)
        statuses = {case["expected"]["status"] for case in golden_cases()}
        self.assertEqual(statuses, {"on_track", "at_risk", "delayed"})


class CheckTest(unittest.TestCase):
    def run_check(self, steps):
        return run_script(STATUS_REPORT, steps, args=["--check", str(GOLDEN)], env=SKILL)

    def test_all_cases_pass_when_every_report_matches(self):
        cases = golden_cases()
        run, requests = self.run_check([matching_report(case) for case in cases])
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        # One request per case, each with that case's log.
        self.assertEqual(len(requests), len(cases))
        for body, case in zip(requests, cases):
            self.assertTrue(body["messages"][0]["content"].endswith("\n\n" + case["log"]))
        for case in cases:
            self.assertIn(f"PASS {case['id']} ({case['category']})", run.stdout)
        self.assertIn(f"{len(cases)} of {len(cases)} cases passed.", run.stdout)
        rows = table(run.stdout)
        self.assertEqual(rows["typical"], ["2", "0", ""])
        self.assertEqual(set(rows), {case["category"] for case in cases})

    def test_a_mismatch_fails_that_case_and_says_why(self):
        cases = golden_cases()
        first, second, third = cases[0], cases[1], cases[2]
        steps = [matching_report(case) for case in cases]
        steps[0] = matching_report(first, status="delayed", top_risk="Nothing relevant")
        steps[1] = matching_report(second, top_risk="Something is wrong")
        steps[2] = matching_report(third, blockers=[], done=[{"time": "08:45", "entry": "x"}])
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        line = next(l for l in run.stdout.splitlines() if l.startswith(f"FAIL {first['id']}"))
        self.assertIn(f"status is delayed, expected {first['expected']['status']}", line)
        self.assertIn("top_risk is 'Nothing relevant', expected a mention of", line)
        self.assertIn(f"FAIL {second['id']} ({second['category']}): top_risk is 'Something is wrong', expected null", run.stdout)
        line = next(l for l in run.stdout.splitlines() if l.startswith(f"FAIL {third['id']}"))
        self.assertIn("done has ['08:45'], expected", line)
        self.assertIn("blockers has nothing, expected", line)
        self.assertIn(f"{len(cases) - 3} of {len(cases)} cases passed.", run.stdout)
        # The table sorts the failures by category and by the field that failed.
        rows = table(run.stdout)
        self.assertEqual(rows["typical"], ["2", "2", "status (1), top_risk (2), top_risk_source (1)"])
        self.assertEqual(rows["multi_project"], ["1", "1", "done (1), blockers (1)"])
        self.assertEqual(rows["missed_deadline"], ["1", "0", ""])
        self.assertEqual(rows["missing_risk"], ["2", "0", ""])

    def test_an_entry_under_the_wrong_heading_fails_even_if_the_counts_match(self):
        cases = golden_cases()
        case = cases[0]
        done, blockers = case["expected"]["done"], case["expected"]["blockers"]
        # Swap one done entry with the blocker: same number of each, wrong entries.
        swapped_done = [{"time": t, "entry": "x"} for t in done[:-1] + blockers[:1]]
        swapped_blockers = [{"time": done[-1], "entry": "x"}]
        steps = [matching_report(c) for c in cases]
        steps[0] = matching_report(case, done=swapped_done, blockers=swapped_blockers)
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        line = next(l for l in run.stdout.splitlines() if l.startswith(f"FAIL {case['id']}"))
        self.assertIn(f"blockers has [{done[-1]!r}], expected {blockers!r}", line)

    def test_a_reassuring_note_named_as_the_risk_fails_on_top_risk(self):
        # Like Meridian's case r045: the log says no trouble is expected, so the answer is null.
        cases = golden_cases()
        case = next(c for c in cases if c["id"] == "reassuring-note")
        note = next(l for l in case["log"].splitlines() if "does not anticipate" in l)
        steps = [
            matching_report(c, top_risk_source=note, top_risk="The permit renewal could slip.") if c is case else matching_report(c)
            for c in cases
        ]
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        line = next(l for l in run.stdout.splitlines() if l.startswith("FAIL reassuring-note"))
        self.assertIn("top_risk is 'The permit renewal could slip.', expected null", line)
        self.assertEqual(table(run.stdout)["missing_risk"], ["2", "1", "top_risk (1)"])

    def test_an_invented_quote_fails_on_top_risk_source(self):
        cases = golden_cases()
        steps = [matching_report(c) for c in cases]
        steps[0] = matching_report(cases[0], top_risk_source="15:30 Waiting on the legal team's budget")
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        self.assertIn(f"FAIL {cases[0]['id']} ({cases[0]['category']}): top_risk_source", run.stdout)
        self.assertIn("isn't in the log", run.stdout)
        self.assertEqual(table(run.stdout)[cases[0]["category"]][2], "top_risk_source (1)")

    def test_smoke_runs_only_the_smoke_cases(self):
        smoke = [case for case in golden_cases() if case.get("smoke")]
        run, requests = run_script(
            STATUS_REPORT, [matching_report(case) for case in smoke], args=["--check", str(GOLDEN), "--smoke"], env=SKILL
        )
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertEqual(len(requests), len(smoke))
        for body, case in zip(requests, smoke):
            self.assertTrue(body["messages"][0]["content"].endswith("\n\n" + case["log"]))
        self.assertIn(f"{len(smoke)} of {len(smoke)} cases passed.", run.stdout)

    def run_with_files(self, steps, smoke=True):
        tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, tmp)
        output, comment = tmp / "results.json", tmp / "comment.md"
        args = ["--check", str(GOLDEN), "--output", str(output), "--comment", str(comment)]
        run, requests = run_script(STATUS_REPORT, steps, args=args + (["--smoke"] if smoke else []), env=SKILL)
        return run, json.loads(output.read_text()), comment.read_text()

    def test_saves_the_results_as_json_and_markdown_when_all_pass(self):
        smoke = [case for case in golden_cases() if case.get("smoke")]
        run, results, comment = self.run_with_files([matching_report(case) for case in smoke])
        self.assertEqual(run.returncode, 0, run.stdout + run.stderr)
        self.assertIs(results["passed"], True)
        self.assertEqual((results["cases_passed"], results["cases"]), (len(smoke), len(smoke)))
        self.assertEqual([r["id"] for r in results["results"]], [case["id"] for case in smoke])
        self.assertTrue(all(r["passed"] and r["problems"] == [] for r in results["results"]))
        self.assertTrue(comment.startswith(f"### ✅ Status report smoke eval: {len(smoke)} of {len(smoke)} cases passed\n"))
        self.assertIn(f"| `{smoke[0]['id']}` | {smoke[0]['category']} | pass |", comment)
        self.assertIn("not this pull request's `SKILL.md`", comment)

    def test_saves_the_failures_with_their_fields(self):
        smoke = [case for case in golden_cases() if case.get("smoke")]
        steps = [matching_report(case) for case in smoke]
        # A "|" in a problem would break the Markdown table, so it's escaped.
        steps[0] = matching_report(smoke[0], status="delayed", top_risk="legal | MSA")
        steps[1] = {"stop": "refusal", "text": "No"}
        run, results, comment = self.run_with_files(steps)
        self.assertEqual(run.returncode, 1)
        self.assertIs(results["passed"], False)
        self.assertEqual(results["cases_passed"], len(smoke) - 2)
        first, second = results["results"][0], results["results"][1]
        self.assertEqual([p["field"] for p in first["problems"]], ["status"])
        self.assertEqual(second["problems"], [{"field": "no report", "problem": "Stopped early: refusal"}])
        self.assertEqual(results["categories"][smoke[1]["category"]]["fields"], {"no report": 1})
        self.assertTrue(comment.startswith(f"### ❌ Status report smoke eval: {len(smoke) - 2} of {len(smoke)} cases passed\n"))
        self.assertIn("Every case must pass, so this check fails.", comment)
        self.assertIn(f"| `{smoke[0]['id']}` | {smoke[0]['category']} | status is delayed, expected at_risk |", comment)
        self.assertIn(f"| `{smoke[1]['id']}` | {smoke[1]['category']} | Stopped early: refusal |", comment)

    def test_escapes_a_pipe_in_a_problem(self):
        smoke = [case for case in golden_cases() if case.get("smoke")]
        steps = [matching_report(case) for case in smoke]
        steps[0] = matching_report(smoke[0], top_risk="a | b")
        run, results, comment = self.run_with_files(steps)
        self.assertIn("top_risk is 'a \\| b', expected", comment)

    def test_the_full_run_is_not_called_smoke(self):
        cases = golden_cases()
        run, results, comment = self.run_with_files([matching_report(case) for case in cases], smoke=False)
        self.assertEqual(results["cases"], len(cases))
        self.assertTrue(comment.startswith("### ✅ Status report eval:"))

    def test_smoke_output_and_comment_need_check(self):
        for flag in (["--smoke"], ["--output", "x.json"], ["--comment", "x.md"]):
            with self.subTest(flag=flag[0]):
                run, requests = run_script(STATUS_REPORT, [REPORT], args=flag, env=SKILL)
                self.assertEqual(run.returncode, 2)
                self.assertIn("go with --check", run.stderr)
                self.assertEqual(len(requests), 0)

    def test_top_risk_keywords_match_any_case(self):
        case = golden_cases()[0]
        keyword = case["expected"]["top_risk_keywords"][-1]
        steps = [matching_report(c) for c in golden_cases()]
        steps[0] = matching_report(case, top_risk=f"waiting on {keyword.lower()} sign-off")
        run, requests = self.run_check(steps)
        self.assertIn(f"PASS {case['id']}", run.stdout)

    def test_a_risk_with_no_blockers_must_still_be_named(self):
        cases = golden_cases()
        case = next(c for c in cases if c["category"] == "missing_risk")
        steps = [matching_report(c, top_risk=None) if c is case else matching_report(c) for c in cases]
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        self.assertIn(f"FAIL {case['id']} (missing_risk): top_risk is None, expected a mention of", run.stdout)

    def test_a_case_that_stops_early_fails_and_the_rest_still_run(self):
        cases = golden_cases()
        steps = [{"stop": "refusal", "text": "No"}] + [matching_report(case) for case in cases[1:]]
        run, requests = self.run_check(steps)
        self.assertEqual(run.returncode, 1)
        self.assertIn(f"FAIL {cases[0]['id']} ({cases[0]['category']}): Stopped early: refusal", run.stdout)
        self.assertEqual(len(requests), len(cases))
        self.assertIn(f"{len(cases) - 1} of {len(cases)} cases passed.", run.stdout)
        self.assertEqual(table(run.stdout)[cases[0]["category"]][2], "no report (1)")


if __name__ == "__main__":
    unittest.main()
