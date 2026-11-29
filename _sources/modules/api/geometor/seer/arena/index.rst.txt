geometor.seer.arena
===================

.. py:module:: geometor.seer.arena

.. autoapi-nested-parse::

   Blind puzzle arena, multimodal trial bundler, training verifier, and vault judge for SEER.

   Separates public puzzle bundles (anonymized ``trial_id``, training pairs, blind test inputs,
   and rendered PNGs) from a sealed host-side answer vault so MCP solver agents cannot peek at
   puzzle identifiers or expected test outputs.



Attributes
----------

.. autoapisummary::

   geometor.seer.arena.DEFAULT_TASKS_ROOT
   geometor.seer.arena.DEFAULT_VAULT_DIR
   geometor.seer.arena.DEFAULT_ARENA_DIR
   geometor.seer.arena.BG_CANVAS
   geometor.seer.arena.BG_CARD
   geometor.seer.arena.FG_TEXT
   geometor.seer.arena.FG_MUTED
   geometor.seer.arena.FG_ACCENT
   geometor.seer.arena.FG_WARN


Functions
---------

.. autoapisummary::

   geometor.seer.arena.get_tasks_root
   geometor.seer.arena.get_vault_dir
   geometor.seer.arena.get_arena_dir
   geometor.seer.arena.resolve_puzzle_path
   geometor.seer.arena.choose_cell_size
   geometor.seer.arena.render_grid_image
   geometor.seer.arena.render_pair_card
   geometor.seer.arena.stack_cards_vertically
   geometor.seer.arena.render_trial_bundle
   geometor.seer.arena.deal_trial
   geometor.seer.arena.deal_head_to_head
   geometor.seer.arena.get_trial_status
   geometor.seer.arena.get_public_trial
   geometor.seer.arena.normalize_predictions
   geometor.seer.arena.submit_trial_predictions
   geometor.seer.arena.verify_solution_on_trial
   geometor.seer.arena.load_scoreboard_records
   geometor.seer.arena.print_scoreboard
   geometor.seer.arena.register_antigravity_mcp
   geometor.seer.arena.main


Module Contents
---------------

.. py:data:: DEFAULT_TASKS_ROOT

.. py:data:: DEFAULT_VAULT_DIR

.. py:data:: DEFAULT_ARENA_DIR

.. py:data:: BG_CANVAS
   :value: (18, 20, 26)


.. py:data:: BG_CARD
   :value: (28, 32, 42)


.. py:data:: FG_TEXT
   :value: (232, 236, 244)


.. py:data:: FG_MUTED
   :value: (156, 166, 184)


.. py:data:: FG_ACCENT
   :value: (110, 190, 255)


.. py:data:: FG_WARN
   :value: (245, 194, 66)


.. py:function:: get_tasks_root(tasks_root: pathlib.Path | str | None = None) -> pathlib.Path

   Resolve the puzzle corpus root directory.


.. py:function:: get_vault_dir(vault_dir: pathlib.Path | str | None = None) -> pathlib.Path

   Resolve the sealed ground-truth vault directory.


.. py:function:: get_arena_dir(arena_dir: pathlib.Path | str | None = None) -> pathlib.Path

   Resolve the public trial bundle output directory.


.. py:function:: resolve_puzzle_path(puzzle_spec: str, tasks_root: pathlib.Path | str | None = None) -> tuple[pathlib.Path, str, str]

   Resolve a puzzle specification into ``(json_path, corpus_label, puzzle_id)``.

   :param puzzle_spec: Direct path, relative subpath like ``ARCv1/training/00d62c1b`` or
                       ``ConceptARC/Center/Center1``, or bare puzzle stem like ``00d62c1b``.
   :param tasks_root: Root directory containing ``ARCv1``, ``ARCv2``, and ``ConceptARC``.

   :returns: Tuple of ``(resolved_json_path, corpus_label, puzzle_id)``.


.. py:function:: choose_cell_size(max_dim: int) -> int

   Choose a crisp pixel cell size so even 30x30 grids stay compact and readable.


.. py:function:: render_grid_image(grid_data: list[list[int]], cell_size: int | None = None) -> PIL.Image.Image

   Render a 2D integer grid using SEER's canonical color palette and cell digits.


.. py:function:: render_pair_card(title: str, left_grid: list[list[int]], right_grid: list[list[int]] | None = None, left_label: str = 'Input', right_label: str = 'Output', third_grid: list[list[int]] | None = None, third_label: str = 'Expected') -> PIL.Image.Image

   Render a labeled side-by-side card for Input -> Output (or blind '?' placeholder).


.. py:function:: stack_cards_vertically(header_text: str, cards: list[PIL.Image.Image]) -> PIL.Image.Image

   Stack rendered pair cards into a single overview board.


.. py:function:: render_trial_bundle(trial_id: str, train_pairs: list[dict[str, Any]], test_inputs: list[dict[str, Any]], trial_dir: pathlib.Path, max_attempts: int = 2) -> dict[str, Any]

   Write ``puzzle.json``, ``README.md``, and ``images/*.png`` into ``trial_dir``.


.. py:function:: deal_trial(puzzle_spec: str, topology: str = 'seer', match_id: str | None = None, max_attempts: int = 2, tasks_root: pathlib.Path | str | None = None, vault_dir: pathlib.Path | str | None = None, arena_dir: pathlib.Path | str | None = None) -> dict[str, Any]

   Deal a single blind puzzle bundle and seal its expected test outputs in the vault.


.. py:function:: deal_head_to_head(puzzle_spec: str, topologies: list[str] | None = None, max_attempts: int = 2, tasks_root: pathlib.Path | str | None = None, vault_dir: pathlib.Path | str | None = None, arena_dir: pathlib.Path | str | None = None) -> dict[str, Any]

   Deal independent anonymized trials on the exact same puzzle for multiple topologies.


.. py:function:: get_trial_status(trial_id: str, vault_dir: pathlib.Path | str | None = None) -> dict[str, Any]

   Return zero-leakage status metadata for a dealt trial.


.. py:function:: get_public_trial(trial_id: str, vault_dir: pathlib.Path | str | None = None) -> dict[str, Any]

   Return full public puzzle data + image paths for ``trial_id`` with zero test leakage.


.. py:function:: normalize_predictions(predictions: Any, expected_num_test: int) -> list[list[list[int]]]

   Validate and normalize predicted test output grid(s) prior to consuming an attempt.


.. py:function:: submit_trial_predictions(trial_id: str, predictions: Any, natural_language_program: str = '', transform_code: str = '', agent_topology: str = '', vault_dir: pathlib.Path | str | None = None) -> dict[str, Any]

   Judge submitted test prediction(s) with strict binary PASS/FAIL and attempt cap.


.. py:function:: verify_solution_on_trial(puzzle_json_path: pathlib.Path | str, solution_py_path: pathlib.Path | str, render_visuals: bool = True) -> dict[str, Any]

   Verify ``solution.py:transform(grid)`` against public training pairs and render test predictions.

   Operates strictly on the public ``puzzle.json`` inside ``trial_dir`` (zero vault access).


.. py:function:: load_scoreboard_records(match_id: str | None = None, vault_dir: pathlib.Path | str | None = None) -> list[dict[str, Any]]

   Load vault records (optionally filtered by ``match_id``) sorted by creation time.


.. py:function:: print_scoreboard(match_id: str | None = None, vault_dir: pathlib.Path | str | None = None, as_json: bool = False) -> None

   Render a host-side reveal scoreboard comparing topologies across dealt trials.


.. py:function:: register_antigravity_mcp(server_bin: str | None = None) -> list[str]

   Register the ``seer`` stdio MCP server in Antigravity's ``mcp_config.json`` files.


.. py:function:: main(argv: list[str] | None = None) -> int

   CLI entry point for ``seer-arena``.


