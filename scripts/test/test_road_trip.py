"""Tests for road_trip.py, against the stand-in Claude API (no network, no key).

    scripts/.venv/bin/python -m unittest discover -s scripts/test
"""

import re
import unittest
from pathlib import Path

from claude_stand_in import results_in, run_script

ROAD_TRIP = Path(__file__).resolve().parent.parent / "road_trip.py"
PLAN = {"stop": "end_turn", "text": "Go to Monterey, then Big Sur."}


def run_road_trip(steps, args=()):
    return run_script(ROAD_TRIP, steps, args)


def weather(city):
    return ("get_weather", {"city": city})


class RoadTripTest(unittest.TestCase):
    def test_request_settings(self):
        run, requests = run_road_trip([PLAN])
        self.assertEqual(run.returncode, 0, run.stderr)
        body = requests[0]
        self.assertEqual(body["model"], "claude-opus-5-5")
        self.assertEqual(body["max_tokens"], 16000)
        self.assertEqual(body["thinking"], {"type": "adaptive", "display": "summarized"})
        self.assertEqual(body["output_config"], {"effort": "medium"})
        self.assertIn("estimate them yourself", body["system"])
        [tool] = body["tools"]
        self.assertEqual(tool["name"], "get_weather")
        self.assertIs(tool["strict"], True)
        self.assertIs(tool["input_schema"]["additionalProperties"], False)
        self.assertEqual(
            body["messages"],
            [{"role": "user", "content": "Plan a road trip out of San Francisco with two stops, weighing weather and drive time."}],
        )

    def test_a_question_on_the_command_line_replaces_the_default(self):
        run, requests = run_road_trip([PLAN], args=["A weekend out of Denver"])
        self.assertEqual(requests[0]["messages"], [{"role": "user", "content": "A weekend out of Denver"}])

    def test_the_same_city_always_gets_the_same_weather(self):
        calls = [weather("Monterey, CA"), weather("Big Sur, CA"), weather(" monterey, ca ")]
        run, requests = run_road_trip([{"stop": "tool_use", "calls": calls}, {"stop": "tool_use", "calls": calls}, PLAN])
        self.assertEqual(run.returncode, 0, run.stderr)
        first, second = results_in(requests, 2), results_in(requests, 3)
        self.assertEqual(first, second)  # and across turns
        reports = [content for content, _ in first]
        for report in reports:
            self.assertRegex(report, r"^.+: \d+F, (sunny|cloudy|foggy|rainy)$")
            self.assertTrue(55 <= int(re.search(r"(\d+)F", report)[1]) <= 85)
        # Monterey with different spacing and case: the same weather.
        self.assertEqual(reports[0].split(": ")[1], reports[2].split(": ")[1])

    def test_different_cities_can_get_different_weather(self):
        cities = ["Monterey, CA", "Big Sur, CA", "Santa Cruz, CA", "Napa, CA", "Sacramento, CA", "Mendocino, CA"]
        run, requests = run_road_trip([{"stop": "tool_use", "calls": [weather(c) for c in cities]}, PLAN])
        self.assertGreater(len({content.split(": ")[1] for content, _ in results_in(requests, 2)}), 1)

    def test_prints_the_thinking_summary_and_the_plan(self):
        steps = [
            {"stop": "tool_use", "thinking": "Check the coast first.", "calls": [weather("Monterey, CA")]},
            {**PLAN, "thinking": "Monterey looks good."},
        ]
        run, requests = run_road_trip(steps)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("Thinking: Check the coast first.", run.stdout)
        self.assertIn("Thinking: Monterey looks good.", run.stdout)
        self.assertIn("Go to Monterey, then Big Sur.", run.stdout)
        # Claude's turn went back unchanged, thinking block included.
        assistant = requests[1]["messages"][1]
        self.assertEqual([b["type"] for b in assistant["content"]], ["thinking", "tool_use"])
        self.assertEqual(assistant["content"][0]["thinking"], "Check the coast first.")

    def test_an_empty_thinking_block_isnt_printed(self):
        run, requests = run_road_trip([PLAN])
        self.assertNotIn("Thinking:", run.stdout)

    def test_an_unknown_tool_goes_back_as_an_error(self):
        call = ("get_drive_time", {"origin": "San Francisco", "destination": "Monterey"})
        run, requests = run_road_trip([{"stop": "tool_use", "calls": [call]}, PLAN])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(results_in(requests, 2), [("Error: Unknown tool: get_drive_time", True)])

    def test_gives_up_after_ten_turns(self):
        run, requests = run_road_trip([{"stop": "tool_use", "calls": [weather("Monterey, CA")]}])
        self.assertEqual(run.returncode, 1)
        self.assertIn("No plan after 10 turns.", run.stderr)
        self.assertEqual(len(requests), 10)
        self.assertEqual(run.stdout.count("Tool call:"), 9)

    def test_other_stop_reasons_stop_without_resending(self):
        for stop in ("refusal", "max_tokens"):
            with self.subTest(stop=stop):
                run, requests = run_road_trip([{"stop": stop, "text": "Partial"}])
                self.assertEqual(run.returncode, 1)
                self.assertIn(f"Stopped early: {stop}", run.stderr)
                self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
