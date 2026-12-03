"""A minimal tool-use agent loop in Python, for learning how one works.

Claude (Claude Sonnet 5) gets a get_weather tool, asks for it, and this
script runs the tool and sends the result back until Claude answers. The
weather is hard-coded; in a real app run_tool would call an API or a
database (see weather.mts for a version that fetches real weather).

Run from scripts/ (Python 3.10 or later):

    python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
    .venv/bin/python agent.py "What should I wear in Austin today?"

Credentials: `ant auth login`, or ANTHROPIC_API_KEY in .env.local beside
this file (git ignores it). A key exported in your shell wins over both.
Tests: test/test_agent.py.
"""

import sys
from pathlib import Path

import anthropic
from dotenv import load_dotenv

MODEL = "claude-sonnet-5"
MAX_TURNS = 5  # stop rather than loop (and pay) forever if Claude keeps calling tools

# The tools list tells Claude what's available: a name, a description, and a
# JSON schema for the input. strict=True guarantees the input matches it.
TOOLS = [
    {
        "name": "get_weather",
        "description": "Get the current weather for a city.",
        "input_schema": {
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "The city to get weather for"},
            },
            "required": ["city"],
            "additionalProperties": False,
        },
        "strict": True,
    }
]


def get_weather(city: str) -> str:
    return f"Weather in {city}: 95F, sunny"  # hard-coded: call a real API here


# run_tool maps the tool name Claude asks for to your code. Keep it in step
# with TOOLS: the input's keys match the function's parameters.
HANDLERS = {"get_weather": get_weather}


def run_tool(name: str, tool_input: dict) -> str:
    handler = HANDLERS.get(name)
    if handler is None:
        raise ValueError(f"Unknown tool: {name}")
    return handler(**tool_input)


def main(question: str) -> int:
    client = anthropic.Anthropic()
    messages = [{"role": "user", "content": question}]

    # The agent loop: each turn sends the whole conversation and switches on
    # the stop reason.
    for turn in range(1, MAX_TURNS + 1):
        response = client.messages.create(
            model=MODEL,
            # Thinking counts toward this limit; only tokens used are billed.
            max_tokens=16000,
            tools=TOOLS,
            messages=messages,
        )
        print(f"Stop reason: {response.stop_reason}")

        if response.stop_reason == "end_turn":
            # Claude is done: print the final text.
            for block in response.content:
                if block.type == "text":
                    print(block.text)
            return 0

        if response.stop_reason != "tool_use":
            # max_tokens, refusal and anything else: nothing in messages has
            # changed, so looping would pay for the same request again.
            print(f"Stopped early: {response.stop_reason}", file=sys.stderr)
            return 1

        if turn == MAX_TURNS:
            break  # no turn left to send results in

        # Run every tool call in this turn. A failing tool goes back to Claude
        # as an error, so it can recover, instead of crashing the script.
        tool_results = []
        for block in response.content:
            if block.type != "tool_use":
                continue
            try:
                result, is_error = run_tool(block.name, block.input), False
            except Exception as error:
                result, is_error = f"Error: {error}", True
            print(f"Tool call: {block.name} {block.input} -> {result}")
            tool_results.append(
                {"type": "tool_result", "tool_use_id": block.id, "content": result, "is_error": is_error}
            )

        # The whole assistant turn goes back unchanged (thinking blocks too),
        # then all the results together in one user message.
        messages.append({"role": "assistant", "content": response.content})
        messages.append({"role": "user", "content": tool_results})

    print(f"No answer after {MAX_TURNS} turns.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    # Doesn't override variables already set in your shell.
    load_dotenv(Path(__file__).with_name(".env.local"))
    sys.exit(main(" ".join(sys.argv[1:]).strip() or "What should I wear in Austin today?"))
