"""Tests for agent.py. Run from the repo root:

    scripts/.venv/bin/python -m unittest discover -s scripts/test

They need no network and no API key: a stand-in Claude API in this process
replies from a script of steps. CI runs them too.
"""

import json
import os
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

AGENT = Path(__file__).resolve().parent.parent / "agent.py"


def start_claude(steps):
    """A stand-in Claude API. One step per request: {stop, calls: [(name, input)], text}.
    The last step repeats if the agent asks for more."""
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            requests.append(body)
            step = steps[min(len(requests), len(steps)) - 1]
            content = [{"type": "thinking", "thinking": "", "signature": "sig"}]
            for i, (name, tool_input) in enumerate(step.get("calls", [])):
                content.append({"type": "tool_use", "id": f"toolu_{len(requests)}_{i}", "name": name, "input": tool_input})
            if step.get("text"):
                content.append({"type": "text", "text": step["text"]})
            data = json.dumps(
                {
                    "id": f"msg_{len(requests)}",
                    "type": "message",
                    "role": "assistant",
                    "model": body["model"],
                    "content": content,
                    "stop_reason": step["stop"],
                    "stop_sequence": None,
                    "usage": {"input_tokens": 1, "output_tokens": 1},
                }
            ).encode()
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


def run_agent(steps, args=()):
    server, requests = start_claude(steps)
    env = {**os.environ, "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}", "ANTHROPIC_API_KEY": "test-key"}
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    env["NO_PROXY"] = env["no_proxy"] = "127.0.0.1,localhost"
    try:
        run = subprocess.run(
            [sys.executable, str(AGENT), *args], env=env, capture_output=True, text=True, timeout=30
        )
    finally:
        server.shutdown()
    return run, requests


def results_in(requests, n):
    """The tool_result blocks sent in request number n (1-based)."""
    last = requests[n - 1]["messages"][-1]
    assert last["role"] == "user"
    return [(block["content"], block["is_error"]) for block in last["content"]]


ANSWER = {"stop": "end_turn", "text": "Shorts and a hat."}
WEATHER = ("get_weather", {"city": "Austin"})


class AgentTest(unittest.TestCase):
    def test_answers_after_a_tool_call(self):
        run, requests = run_agent([{"stop": "tool_use", "calls": [WEATHER]}, ANSWER])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertIn("Shorts and a hat.", run.stdout)
        self.assertEqual(results_in(requests, 2), [("Weather in Austin: 95F, sunny", False)])
        # The whole assistant turn went back unchanged, thinking block included.
        assistant = requests[1]["messages"][1]
        self.assertEqual(assistant["role"], "assistant")
        self.assertEqual([b["type"] for b in assistant["content"]], ["thinking", "tool_use"])
        self.assertEqual(assistant["content"][0]["signature"], "sig")

    def test_request_settings(self):
        run, requests = run_agent([ANSWER], args=["What should I wear in Leeds?"])
        body = requests[0]
        self.assertEqual(body["model"], "claude-sonnet-5")
        self.assertEqual(body["max_tokens"], 16000)
        self.assertEqual([tool["name"] for tool in body["tools"]], ["get_weather", "lookup_building_code"])
        for tool in body["tools"]:
            with self.subTest(tool=tool["name"]):
                self.assertIs(tool["strict"], True)
                self.assertIs(tool["input_schema"]["additionalProperties"], False)
                schema = tool["input_schema"]
                self.assertEqual(sorted(schema["required"]), sorted(schema["properties"]))
        code = body["tools"][1]["input_schema"]["properties"]
        self.assertEqual(code["code"]["enum"], ["IBC", "IRC"])
        self.assertEqual(code["edition"]["enum"], ["2021", "2024"])
        self.assertIn("don't quote code from memory", body["tools"][1]["description"])
        self.assertEqual(body["messages"], [{"role": "user", "content": "What should I wear in Leeds?"}])

    def test_parallel_calls_go_back_in_one_message(self):
        calls = [WEATHER, ("get_weather", {"city": "Leeds"})]
        run, requests = run_agent([{"stop": "tool_use", "calls": calls}, ANSWER])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(
            results_in(requests, 2),
            [("Weather in Austin: 95F, sunny", False), ("Weather in Leeds: 95F, sunny", False)],
        )

    def test_a_failing_tool_goes_back_as_an_error(self):
        run, requests = run_agent([{"stop": "tool_use", "calls": [("get_time", {"city": "Austin"})]}, ANSWER])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(results_in(requests, 2), [("Error: Unknown tool: get_time", True)])

    def test_looks_up_a_building_code_section(self):
        call = ("lookup_building_code", {"code": "IBC", "edition": "2021", "section": "1011.5"})
        run, requests = run_agent([{"stop": "tool_use", "calls": [call]}, ANSWER])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(
            results_in(requests, 2),
            [
                (
                    "IBC 2021 section 1011.5: [placeholder text for IBC 2021 section 1011.5]"
                    " Subsections: 1011.5.1, 1011.5.2.",
                    False,
                )
            ],
        )

    def test_a_missing_section_suggests_its_parent(self):
        call = ("lookup_building_code", {"code": "IBC", "edition": "2024", "section": "1011.5.2"})
        run, requests = run_agent([{"stop": "tool_use", "calls": [call]}, ANSWER])
        self.assertEqual(
            results_in(requests, 2),
            [("Error: IBC 2024 has no section 1011.5.2; try the parent section 1011.5", True)],
        )

    def test_a_malformed_section_number_goes_back_as_an_error(self):
        for section in ("Section 1011.5.2", "IBC 1011.5.2", "stair risers", "1011..5"):
            with self.subTest(section=section):
                call = ("lookup_building_code", {"code": "IBC", "edition": "2021", "section": section})
                run, requests = run_agent([{"stop": "tool_use", "calls": [call]}, ANSWER])
                [(content, is_error)] = results_in(requests, 2)
                self.assertIs(is_error, True)
                self.assertIn("isn't a section number", content)

    def test_different_tools_in_one_turn_answer_in_order(self):
        calls = [WEATHER, ("lookup_building_code", {"code": "IRC", "edition": "2021", "section": "R311.7.5.1"})]
        run, requests = run_agent([{"stop": "tool_use", "calls": calls}, ANSWER])
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(
            results_in(requests, 2),
            [
                ("Weather in Austin: 95F, sunny", False),
                ("IRC 2021 section R311.7.5.1: [placeholder text for IRC 2021 section R311.7.5.1]", False),
            ],
        )

    def test_gives_up_after_five_turns(self):
        run, requests = run_agent([{"stop": "tool_use", "calls": [WEATHER]}])
        self.assertEqual(run.returncode, 1)
        self.assertIn("No answer after 5 turns.", run.stderr)
        self.assertEqual(len(requests), 5)
        # The fifth turn's tool call isn't run: there is no turn left to send it in.
        self.assertEqual(run.stdout.count("Tool call:"), 4)

    def test_other_stop_reasons_stop_without_resending(self):
        for stop in ("refusal", "max_tokens"):
            with self.subTest(stop=stop):
                run, requests = run_agent([{"stop": stop}])
                self.assertEqual(run.returncode, 1)
                self.assertIn(f"Stopped early: {stop}", run.stderr)
                self.assertEqual(len(requests), 1)


if __name__ == "__main__":
    unittest.main()
