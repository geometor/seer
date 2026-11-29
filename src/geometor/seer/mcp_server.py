"""MCP stdio server and client helper for SEER Blind Puzzle Arena (`seer-mcp`).

Implements zero-dependency JSON-RPC 2.0 over stdio (supporting both ``Content-Length``
framing and newline-delimited JSON-RPC) on Python 3.13. Exposes strictly blind-safe
solver tools so MCP agents receive zero ground-truth test leakage and zero puzzle ID hints.
"""

from __future__ import annotations

import json
import subprocess
import sys
from collections.abc import Callable
from typing import Any, BinaryIO

from geometor.seer import __version__
from geometor.seer.arena import (
    get_public_trial,
    get_trial_status,
    submit_trial_predictions,
)


def seer_get_trial(trial_id: str) -> dict[str, Any]:
    """Fetch public training pairs, blind test input(s), rendered PNG paths, and remaining attempts for ``trial_id``."""
    return get_public_trial(trial_id=trial_id)


def seer_trial_status(trial_id: str) -> dict[str, Any]:
    """Return status (``OPEN``, ``PASSED``, ``EXHAUSTED``) and remaining attempt count for ``trial_id``."""
    return get_trial_status(trial_id=trial_id)


def seer_submit_trial(
    trial_id: str,
    predictions: list[list[list[int]]],
    natural_language_program: str = "",
    transform_code: str = "",
    agent_topology: str = "",
) -> dict[str, Any]:
    """Submit predicted test output grid(s) for ``trial_id`` and receive strict binary ``PASS`` / ``FAIL``."""
    return submit_trial_predictions(
        trial_id=trial_id,
        predictions=predictions,
        natural_language_program=natural_language_program,
        transform_code=transform_code,
        agent_topology=agent_topology,
    )


TOOL_REGISTRY: dict[str, tuple[Callable[..., dict[str, Any]], dict[str, Any]]] = {
    "seer_get_trial": (
        seer_get_trial,
        {
            "description": (
                "Retrieve public training pairs, blind test input grid(s), rendered PNG image paths, "
                "and attempt budget for an anonymized SEER puzzle trial."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "trial_id": {
                        "type": "string",
                        "description": "Anonymized trial identifier (e.g. 'trial_a1b2c3d4').",
                    },
                },
                "required": ["trial_id"],
            },
        },
    ),
    "seer_trial_status": (
        seer_trial_status,
        {
            "description": (
                "Check current trial status ('OPEN', 'PASSED', or 'EXHAUSTED') and remaining "
                "submission attempts without consuming an attempt."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "trial_id": {
                        "type": "string",
                        "description": "Anonymized trial identifier.",
                    },
                },
                "required": ["trial_id"],
            },
        },
    ),
    "seer_submit_trial": (
        seer_submit_trial,
        {
            "description": (
                "Submit predicted 2D integer output grid(s) (values 0..9) for all blind test inputs "
                "in a SEER trial. Enforces a strict 2-attempt cap and returns binary 'PASS' or 'FAIL' "
                "with zero ground-truth leakage."
            ),
            "inputSchema": {
                "type": "object",
                "properties": {
                    "trial_id": {
                        "type": "string",
                        "description": "Anonymized trial identifier.",
                    },
                    "predictions": {
                        "type": "array",
                        "description": (
                            "List of predicted 2D integer grids (one list[list[int]] per test input in puzzle.json)."
                        ),
                        "items": {
                            "type": "array",
                            "items": {
                                "type": "array",
                                "items": {"type": "integer", "minimum": 0, "maximum": 9},
                            },
                        },
                    },
                    "natural_language_program": {
                        "type": "string",
                        "description": (
                            "SEER Perception & Discernment natural-language transformation program."
                        ),
                        "default": "",
                    },
                    "transform_code": {
                        "type": "string",
                        "description": "Synthesized Python transform(grid) source code.",
                        "default": "",
                    },
                    "agent_topology": {
                        "type": "string",
                        "description": "Solver topology tag (e.g. 'single-seer' or 'dreamer-coder').",
                        "default": "",
                    },
                },
                "required": ["trial_id", "predictions"],
            },
        },
    ),
}


def read_rpc_message(stream: BinaryIO) -> tuple[dict[str, Any] | None, str]:
    """Read one JSON-RPC message supporting both Content-Length framing and line-delimited JSON."""
    while True:
        first_line = stream.readline()
        if not first_line:
            return None, "line"
        stripped = first_line.strip()
        if not stripped:
            continue
        if stripped.lower().startswith(b"content-length:"):
            length = int(stripped.split(b":", 1)[1].strip())
            while True:
                hdr = stream.readline()
                if not hdr or hdr in (b"\r\n", b"\n"):
                    break
            body = stream.read(length)
            return json.loads(body.decode("utf-8")), "framed"
        return json.loads(stripped.decode("utf-8")), "line"


def write_rpc_message(stream: BinaryIO, payload: dict[str, Any], mode: str = "line") -> None:
    """Write a JSON-RPC response matching the client's framing mode."""
    raw = json.dumps(payload).encode("utf-8")
    if mode == "framed":
        header = f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii")
        stream.write(header + raw)
    else:
        stream.write(raw + b"\n")
    stream.flush()


def handle_rpc_request(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Process one JSON-RPC 2.0 request dictionary and return a response dictionary."""
    msg_id = msg.get("id")
    method = msg.get("method", "")
    params = msg.get("params") or {}

    if method.startswith("notifications/") or msg_id is None:
        return None

    if method == "ping":
        return {"jsonrpc": "2.0", "id": msg_id, "result": {}}

    if method == "initialize":
        return {
            "jsonrpc": "2.0",
            "id": msg_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "geometor-seer", "version": __version__},
            },
        }

    if method == "tools/list":
        tools_list = [
            {
                "name": name,
                "description": meta["description"],
                "inputSchema": meta["inputSchema"],
            }
            for name, (_, meta) in TOOL_REGISTRY.items()
        ]
        return {"jsonrpc": "2.0", "id": msg_id, "result": {"tools": tools_list}}

    if method == "tools/call":
        tname = params.get("name")
        targs = params.get("arguments") or {}
        if tname not in TOOL_REGISTRY:
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "error": {"code": -32601, "message": f"Unknown tool: {tname}"},
            }
        fn, _ = TOOL_REGISTRY[tname]
        try:
            out = fn(**targs)
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps(out, indent=2)}],
                    "isError": False,
                },
            }
        except Exception as exc:  # noqa: BLE001
            return {
                "jsonrpc": "2.0",
                "id": msg_id,
                "result": {
                    "content": [{"type": "text", "text": json.dumps({"error": str(exc)})}],
                    "isError": True,
                },
            }

    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": -32601, "message": f"Method not found: {method}"},
    }


def run_stdio_jsonrpc() -> None:
    """Run the MCP JSON-RPC 2.0 server loop over standard input/output."""
    in_stream = sys.stdin.buffer
    out_stream = sys.stdout.buffer
    while True:
        try:
            msg, framing_mode = read_rpc_message(in_stream)
        except (json.JSONDecodeError, UnicodeDecodeError, ValueError) as exc:
            sys.stderr.write(f"seer-mcp parse error: {exc}\n")
            continue
        if msg is None:
            break
        resp = handle_rpc_request(msg)
        if resp is not None:
            write_rpc_message(out_stream, resp, mode=framing_mode)


def call_mcp_stdio(
    tool_name: str,
    arguments: dict[str, Any],
    server_cmd: list[str] | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Execute a full MCP stdio JSON-RPC handshake + ``tools/call`` for standalone CLI runners and tests."""
    cmd = server_cmd or [sys.executable, "-m", "geometor.seer.mcp_server"]
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    assert proc.stdin is not None and proc.stdout is not None
    try:
        write_rpc_message(
            proc.stdin,
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2024-11-05",
                    "capabilities": {},
                    "clientInfo": {"name": "seer-mcp-client", "version": __version__},
                },
            },
            mode="framed",
        )
        init_resp, _ = read_rpc_message(proc.stdout)
        if not init_resp or "error" in init_resp:
            raise RuntimeError(f"MCP initialize failed: {init_resp}")

        write_rpc_message(
            proc.stdin,
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            mode="framed",
        )
        write_rpc_message(
            proc.stdin,
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {"name": tool_name, "arguments": arguments},
            },
            mode="framed",
        )
        call_resp, _ = read_rpc_message(proc.stdout)
        if not call_resp or "error" in call_resp:
            raise RuntimeError(f"MCP tools/call failed: {call_resp}")

        result = call_resp["result"]
        text_payload = result["content"][0]["text"]
        parsed = json.loads(text_payload)
        if result.get("isError"):
            raise RuntimeError(parsed.get("error", text_payload))
        return parsed
    finally:
        proc.stdin.close()
        proc.wait(timeout=5)


def main() -> None:
    """Entry point for ``seer-mcp`` stdio server."""
    run_stdio_jsonrpc()


if __name__ == "__main__":
    main()
