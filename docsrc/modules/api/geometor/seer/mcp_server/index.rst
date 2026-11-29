geometor.seer.mcp_server
========================

.. py:module:: geometor.seer.mcp_server

.. autoapi-nested-parse::

   MCP stdio server and client helper for SEER Blind Puzzle Arena (`seer-mcp`).

   Implements zero-dependency JSON-RPC 2.0 over stdio (supporting both ``Content-Length``
   framing and newline-delimited JSON-RPC) on Python 3.13. Exposes strictly blind-safe
   solver tools so MCP agents receive zero ground-truth test leakage and zero puzzle ID hints.



Attributes
----------

.. autoapisummary::

   geometor.seer.mcp_server.TOOL_REGISTRY


Functions
---------

.. autoapisummary::

   geometor.seer.mcp_server.seer_get_trial
   geometor.seer.mcp_server.seer_trial_status
   geometor.seer.mcp_server.seer_submit_trial
   geometor.seer.mcp_server.read_rpc_message
   geometor.seer.mcp_server.write_rpc_message
   geometor.seer.mcp_server.handle_rpc_request
   geometor.seer.mcp_server.run_stdio_jsonrpc
   geometor.seer.mcp_server.call_mcp_stdio
   geometor.seer.mcp_server.main


Module Contents
---------------

.. py:function:: seer_get_trial(trial_id: str) -> dict[str, Any]

   Fetch public training pairs, blind test input(s), rendered PNG paths, and remaining attempts for ``trial_id``.


.. py:function:: seer_trial_status(trial_id: str) -> dict[str, Any]

   Return status (``OPEN``, ``PASSED``, ``EXHAUSTED``) and remaining attempt count for ``trial_id``.


.. py:function:: seer_submit_trial(trial_id: str, predictions: list[list[list[int]]], natural_language_program: str = '', transform_code: str = '', agent_topology: str = '') -> dict[str, Any]

   Submit predicted test output grid(s) for ``trial_id`` and receive strict binary ``PASS`` / ``FAIL``.


.. py:data:: TOOL_REGISTRY
   :type:  dict[str, tuple[collections.abc.Callable[..., dict[str, Any]], dict[str, Any]]]

.. py:function:: read_rpc_message(stream: BinaryIO) -> tuple[dict[str, Any] | None, str]

   Read one JSON-RPC message supporting both Content-Length framing and line-delimited JSON.


.. py:function:: write_rpc_message(stream: BinaryIO, payload: dict[str, Any], mode: str = 'line') -> None

   Write a JSON-RPC response matching the client's framing mode.


.. py:function:: handle_rpc_request(msg: dict[str, Any]) -> dict[str, Any] | None

   Process one JSON-RPC 2.0 request dictionary and return a response dictionary.


.. py:function:: run_stdio_jsonrpc() -> None

   Run the MCP JSON-RPC 2.0 server loop over standard input/output.


.. py:function:: call_mcp_stdio(tool_name: str, arguments: dict[str, Any], server_cmd: list[str] | None = None, env: dict[str, str] | None = None) -> dict[str, Any]

   Execute a full MCP stdio JSON-RPC handshake + ``tools/call`` for standalone CLI runners and tests.


.. py:function:: main() -> None

   Entry point for ``seer-mcp`` stdio server.


