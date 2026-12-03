"""Plan a road trip with Claude (Claude Opus 5.5), weighing weather and drive time.

A tool-use loop like agent.py, with Claude's reasoning shown: thinking is
summarized and printed as it goes. The weather is made up (a stub), but
stable: the same city always gets the same weather. There's no drive-time
tool, so Claude estimates drive times itself and is asked to say so.

Run from scripts/ (Python 3.10 or later):

    python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
    .venv/bin/python road_trip.py
    .venv/bin/python road_trip.py "A weekend trip out of Denver with one stop"

Credentials: `ant auth login`, or ANTHROPIC_API_KEY in .env.local beside
this file (git ignores it). A key exported in your shell wins over both.
Tests: test/test_road_trip.py.
"""

import random
import sys
from pathlib import Path

import anthropic
from dotenv import load_dotenv

MODEL = "claude-opus-5-5"
MAX_TURNS = 10  # planning can take several rounds of lookups; don't loop (and pay) forever

SYSTEM = (
    "You plan road trips. Check the weather with get_weather for each place you consider. "
    "No tool gives drive times: estimate them yourself and say they're estimates."
)

TOOLS = [
    {
        "name": "get_weather",
        "description": "Get the current weather for a city.",
        "input_schema": {
            "type": "object",
            "properties": {
                "city": {"type": "string", "description": "City and state, e.g. Monterey, CA"},
            },
            "required": ["city"],
            "additionalProperties": False,
        },
        "strict": True,
    },
]

CONDITIONS = ["sunny", "cloudy", "foggy", "rainy"]


def get_weather(city: str) -> str:
    # Made-up weather, but the same city always gets the same answer, so
    # Claude never sees two different reports for one place. A real app
    # would call a weather service (see weather.mts).
    rng = random.Random(city.strip().lower())
    return f"{city}: {rng.randint(55, 85)}F, {rng.choice(CONDITIONS)}"


HANDLERS = {"get_weather": get_weather}


def run_tool(name: str, tool_input: dict) -> str:
    handler = HANDLERS.get(name)
    if handler is None:
        raise ValueError(f"Unknown tool: {name}")
    return handler(**tool_input)


def main(request: str) -> int:
    client = anthropic.Anthropic()
    messages = [{"role": "user", "content": request}]

    for turn in range(1, MAX_TURNS + 1):
        response = client.messages.create(
            model=MODEL,
            max_tokens=16000,  # thinking counts toward this
            system=SYSTEM,
            # Opus 5.5 always thinks; "summarized" returns a readable summary
            # of the reasoning instead of an empty thinking block.
            thinking={"type": "adaptive", "display": "summarized"},
            output_config={"effort": "medium"},  # low | medium | high | xhigh | max
            tools=TOOLS,
            messages=messages,
        )

        for block in response.content:
            if block.type == "thinking" and block.thinking:
                print(f"Thinking: {block.thinking}")
            elif block.type == "text":
                print(block.text)

        if response.stop_reason == "end_turn":
            return 0

        if response.stop_reason != "tool_use":
            # max_tokens, refusal and anything else: resending the same
            # request would pay for the same result again.
            print(f"Stopped early: {response.stop_reason}", file=sys.stderr)
            return 1

        if turn == MAX_TURNS:
            break  # no turn left to send results in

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

        # Claude's turn goes back unchanged (thinking blocks included), then
        # all the results together in one user message.
        messages.append({"role": "assistant", "content": response.content})
        messages.append({"role": "user", "content": tool_results})

    print(f"No plan after {MAX_TURNS} turns.", file=sys.stderr)
    return 1


if __name__ == "__main__":
    # Beside this file, wherever you run it from. Doesn't override variables
    # already set in your shell.
    load_dotenv(Path(__file__).with_name(".env.local"))
    default = "Plan a road trip out of San Francisco with two stops, weighing weather and drive time."
    sys.exit(main(" ".join(sys.argv[1:]).strip() or default))
