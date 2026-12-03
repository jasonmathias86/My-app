"""A stand-in Claude API for the Python scripts' tests: no network, no key.

One step per request: {stop, calls: [(name, input)], text, thinking}. The last
step repeats if the script asks for more.
"""

import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer


def start_claude(steps):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["content-length"])))
            requests.append(body)
            step = steps[min(len(requests), len(steps)) - 1]
            content = [{"type": "thinking", "thinking": step.get("thinking", ""), "signature": "sig"}]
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


def run_script(script, steps, args=()):
    """Run a script against the stand-in; returns (completed process, request bodies)."""
    server, requests = start_claude(steps)
    env = {**os.environ, "ANTHROPIC_BASE_URL": f"http://127.0.0.1:{server.server_port}", "ANTHROPIC_API_KEY": "test-key"}
    env.pop("ANTHROPIC_AUTH_TOKEN", None)
    env["NO_PROXY"] = env["no_proxy"] = "127.0.0.1,localhost"
    try:
        run = subprocess.run([sys.executable, str(script), *args], env=env, capture_output=True, text=True, timeout=30)
    finally:
        server.shutdown()
    return run, requests


def results_in(requests, n):
    """The tool_result blocks sent in request number n (1-based)."""
    last = requests[n - 1]["messages"][-1]
    assert last["role"] == "user"
    return [(block["content"], block["is_error"]) for block in last["content"]]
