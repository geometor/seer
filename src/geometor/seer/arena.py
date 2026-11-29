"""Blind puzzle arena, multimodal trial bundler, training verifier, and vault judge for SEER.

Separates public puzzle bundles (anonymized ``trial_id``, training pairs, blind test inputs,
and rendered PNGs) from a sealed host-side answer vault so MCP solver agents cannot peek at
puzzle identifiers or expected test outputs.
"""

from __future__ import annotations

import argparse
import copy
import datetime as dt
import importlib.util
import json
import os
import secrets
import sys
import traceback
from collections.abc import Callable
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont
from rich.console import Console
from rich.table import Table

from geometor.seer.tasks.grid import COLOR_MAP, Grid

DEFAULT_TASKS_ROOT = Path("/home/phi/PROJECTS/geometor/seer_sessions/tasks")
DEFAULT_VAULT_DIR = Path.home() / ".local" / "share" / "geometor-seer" / "vault"
DEFAULT_ARENA_DIR = Path("/home/phi/PROJECTS/geometor/seer/arena_runs")

BG_CANVAS = (18, 20, 26)
BG_CARD = (28, 32, 42)
FG_TEXT = (232, 236, 244)
FG_MUTED = (156, 166, 184)
FG_ACCENT = (110, 190, 255)
FG_WARN = (245, 194, 66)


def get_tasks_root(tasks_root: Path | str | None = None) -> Path:
    """Resolve the puzzle corpus root directory."""
    if tasks_root is not None:
        return Path(tasks_root).expanduser().resolve()
    env_val = os.environ.get("SEER_TASKS_ROOT")
    if env_val:
        return Path(env_val).expanduser().resolve()
    return DEFAULT_TASKS_ROOT


def get_vault_dir(vault_dir: Path | str | None = None) -> Path:
    """Resolve the sealed ground-truth vault directory."""
    if vault_dir is not None:
        path = Path(vault_dir).expanduser().resolve()
    else:
        env_val = os.environ.get("SEER_VAULT_DIR")
        path = Path(env_val).expanduser().resolve() if env_val else DEFAULT_VAULT_DIR
    path.mkdir(parents=True, exist_ok=True)
    return path


def get_arena_dir(arena_dir: Path | str | None = None) -> Path:
    """Resolve the public trial bundle output directory."""
    if arena_dir is not None:
        path = Path(arena_dir).expanduser().resolve()
    else:
        env_val = os.environ.get("SEER_ARENA_DIR")
        path = Path(env_val).expanduser().resolve() if env_val else DEFAULT_ARENA_DIR
    path.mkdir(parents=True, exist_ok=True)
    return path


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    """Load a clean monospace/sans font with fallback to Pillow's default."""
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
    ]
    for font_path in candidates:
        if os.path.exists(font_path):
            try:
                return ImageFont.truetype(font_path, size)
            except OSError:
                continue
    return ImageFont.load_default()


def resolve_puzzle_path(
    puzzle_spec: str,
    tasks_root: Path | str | None = None,
) -> tuple[Path, str, str]:
    """Resolve a puzzle specification into ``(json_path, corpus_label, puzzle_id)``.

    Args:
        puzzle_spec: Direct path, relative subpath like ``ARCv1/training/00d62c1b`` or
            ``ConceptARC/Center/Center1``, or bare puzzle stem like ``00d62c1b``.
        tasks_root: Root directory containing ``ARCv1``, ``ARCv2``, and ``ConceptARC``.

    Returns:
        Tuple of ``(resolved_json_path, corpus_label, puzzle_id)``.
    """
    direct = Path(puzzle_spec).expanduser()
    if direct.is_file():
        resolved = direct.resolve()
        return resolved, resolved.parent.name, resolved.stem

    root = get_tasks_root(tasks_root)
    cleaned = puzzle_spec.strip().removesuffix(".json")
    candidate_rel = root / f"{cleaned}.json"
    if candidate_rel.is_file():
        rel_parts = candidate_rel.relative_to(root).parts
        corpus = "/".join(rel_parts[:-1]) if len(rel_parts) > 1 else "custom"
        return candidate_rel.resolve(), corpus, candidate_rel.stem

    search_dirs = [
        ("ARCv1/training", root / "ARCv1" / "training"),
        ("ARCv1/evaluation", root / "ARCv1" / "evaluation"),
        ("ARCv2/training", root / "ARCv2" / "training"),
        ("ARCv2/evaluation", root / "ARCv2" / "evaluation"),
    ]
    for label, folder in search_dirs:
        candidate = folder / f"{cleaned}.json"
        if candidate.is_file():
            return candidate.resolve(), label, candidate.stem

    concept_root = root / "ConceptARC"
    if concept_root.is_dir():
        for sub in sorted(concept_root.iterdir()):
            if sub.is_dir():
                candidate = sub / f"{cleaned}.json"
                if candidate.is_file():
                    return candidate.resolve(), f"ConceptARC/{sub.name}", candidate.stem

    raise FileNotFoundError(
        f"Could not resolve puzzle '{puzzle_spec}' directly or under {root}"
    )


def choose_cell_size(max_dim: int) -> int:
    """Choose a crisp pixel cell size so even 30x30 grids stay compact and readable."""
    if max_dim <= 10:
        return 44
    if max_dim <= 18:
        return 32
    return 24


def render_grid_image(grid_data: list[list[int]], cell_size: int | None = None) -> Image.Image:
    """Render a 2D integer grid using SEER's canonical color palette and cell digits."""
    grid_obj = Grid(grid_data)
    max_dim = max(grid_obj.height, grid_obj.width)
    csize = cell_size if cell_size is not None else choose_cell_size(max_dim)
    return grid_obj.to_image(cell_size=csize, add_text=(csize >= 22))


def render_pair_card(
    title: str,
    left_grid: list[list[int]],
    right_grid: list[list[int]] | None = None,
    left_label: str = "Input",
    right_label: str = "Output",
    third_grid: list[list[int]] | None = None,
    third_label: str = "Expected",
) -> Image.Image:
    """Render a labeled side-by-side card for Input -> Output (or blind '?' placeholder)."""
    dims = [len(left_grid), len(left_grid[0])]
    if right_grid is not None:
        dims.extend([len(right_grid), len(right_grid[0])])
    if third_grid is not None:
        dims.extend([len(third_grid), len(third_grid[0])])
    csize = choose_cell_size(max(dims))

    left_img = render_grid_image(left_grid, cell_size=csize)
    if right_grid is not None:
        right_img = render_grid_image(right_grid, cell_size=csize)
    else:
        placeholder_size = max(120, min(220, max(left_img.width, left_img.height)))
        right_img = Image.new("RGB", (placeholder_size, placeholder_size), (38, 42, 56))
        pdraw = ImageDraw.Draw(right_img)
        pdraw.rectangle(
            [2, 2, placeholder_size - 3, placeholder_size - 3],
            outline=FG_WARN,
            width=2,
        )
        qfont = _load_font(42)
        bbox = pdraw.textbbox((0, 0), "?", font=qfont)
        pdraw.text(
            ((placeholder_size - (bbox[2] - bbox[0])) // 2, (placeholder_size - (bbox[3] - bbox[1])) // 2 - 4),
            "?",
            fill=FG_WARN,
            font=qfont,
        )

    third_img = render_grid_image(third_grid, cell_size=csize) if third_grid is not None else None

    pad = 20
    header_h = 52
    arrow_w = 64
    card_w = pad * 2 + left_img.width + arrow_w + right_img.width
    max_img_h = max(left_img.height, right_img.height)
    if third_img is not None:
        card_w += arrow_w + third_img.width
        max_img_h = max(max_img_h, third_img.height)
    card_h = header_h + max_img_h + pad

    card = Image.new("RGB", (card_w, card_h), BG_CARD)
    draw = ImageDraw.Draw(card)
    title_font = _load_font(16)
    sub_font = _load_font(13)
    arrow_font = _load_font(22)

    draw.text((pad, 8), title, fill=FG_ACCENT, font=title_font)

    l_sub = f"{left_label} ({len(left_grid)}x{len(left_grid[0])})"
    draw.text((pad, 30), l_sub, fill=FG_MUTED, font=sub_font)
    ly = header_h + (max_img_h - left_img.height) // 2
    card.paste(left_img, (pad, ly))

    arrow1_x = pad + left_img.width + (arrow_w - 28) // 2
    arrow_y = header_h + max_img_h // 2 - 12
    draw.text((arrow1_x, arrow_y), "-->", fill=FG_TEXT, font=arrow_font)

    rx = pad + left_img.width + arrow_w
    if right_grid is not None:
        r_sub = f"{right_label} ({len(right_grid)}x{len(right_grid[0])})"
    else:
        r_sub = f"{right_label} (?x?)"
    draw.text((rx, 30), r_sub, fill=FG_MUTED, font=sub_font)
    ry = header_h + (max_img_h - right_img.height) // 2
    card.paste(right_img, (rx, ry))

    if third_img is not None and third_grid is not None:
        arrow2_x = rx + right_img.width + (arrow_w - 28) // 2
        draw.text((arrow2_x, arrow_y), "vs", fill=FG_WARN, font=arrow_font)
        tx = rx + right_img.width + arrow_w
        t_sub = f"{third_label} ({len(third_grid)}x{len(third_grid[0])})"
        draw.text((tx, 30), t_sub, fill=FG_MUTED, font=sub_font)
        ty = header_h + (max_img_h - third_img.height) // 2
        card.paste(third_img, (tx, ty))

    return card


def stack_cards_vertically(header_text: str, cards: list[Image.Image]) -> Image.Image:
    """Stack rendered pair cards into a single overview board."""
    margin = 20
    gap = 14
    banner_h = 44
    board_w = max(c.width for c in cards) + margin * 2
    board_h = banner_h + sum(c.height for c in cards) + gap * (len(cards) - 1) + margin

    board = Image.new("RGB", (board_w, board_h), BG_CANVAS)
    draw = ImageDraw.Draw(board)
    hfont = _load_font(18)
    draw.text((margin, 12), header_text, fill=FG_TEXT, font=hfont)

    y = banner_h
    for card in cards:
        board.paste(card, (margin, y))
        y += card.height + gap
    return board


def _format_color_counts(grid_data: list[list[int]]) -> str:
    """Format compact color histogram string for a 2D integer grid."""
    counts = Grid(grid_data).color_counts
    return ", ".join(f"{ int(k) }:{ int(v) }" for k, v in sorted(counts.items()))


def render_trial_bundle(
    trial_id: str,
    train_pairs: list[dict[str, Any]],
    test_inputs: list[dict[str, Any]],
    trial_dir: Path,
    max_attempts: int = 2,
) -> dict[str, Any]:
    """Write ``puzzle.json``, ``README.md``, and ``images/*.png`` into ``trial_dir``."""
    trial_dir.mkdir(parents=True, exist_ok=True)
    images_dir = trial_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    public_puzzle = {
        "trial_id": trial_id,
        "max_attempts": max_attempts,
        "train": [
            {
                "index": idx,
                "input": pair["input"],
                "output": pair["output"],
            }
            for idx, pair in enumerate(train_pairs)
        ],
        "test": [
            {
                "index": idx,
                "input": item["input"],
            }
            for idx, item in enumerate(test_inputs)
        ],
    }
    puzzle_json_path = trial_dir / "puzzle.json"
    puzzle_json_path.write_text(json.dumps(public_puzzle, indent=2) + "\n", encoding="utf-8")

    pair_cards: list[Image.Image] = []
    image_manifest: dict[str, Any] = {
        "overview": "",
        "train_pairs": [],
        "test_inputs": [],
    }

    for idx, pair in enumerate(train_pairs):
        in_png = images_dir / f"train_{idx:02d}_input.png"
        out_png = images_dir / f"train_{idx:02d}_output.png"
        pair_png = images_dir / f"train_{idx:02d}_pair.png"

        render_grid_image(pair["input"]).save(in_png)
        render_grid_image(pair["output"]).save(out_png)
        card = render_pair_card(
            f"Train Pair {idx}",
            pair["input"],
            pair["output"],
            left_label="Input",
            right_label="Output",
        )
        card.save(pair_png)
        pair_cards.append(card)
        image_manifest["train_pairs"].append(
            {
                "index": idx,
                "input_png": str(in_png),
                "output_png": str(out_png),
                "pair_png": str(pair_png),
            }
        )

    for idx, item in enumerate(test_inputs):
        test_in_png = images_dir / f"test_{idx:02d}_input.png"
        test_card_png = images_dir / f"test_{idx:02d}_blind.png"
        render_grid_image(item["input"]).save(test_in_png)
        tcard = render_pair_card(
            f"Blind Test {idx}",
            item["input"],
            None,
            left_label="Test Input",
            right_label="Predict Output",
        )
        tcard.save(test_card_png)
        pair_cards.append(tcard)
        image_manifest["test_inputs"].append(
            {
                "index": idx,
                "input_png": str(test_in_png),
                "blind_card_png": str(test_card_png),
            }
        )

    overview_png = images_dir / "overview.png"
    overview_img = stack_cards_vertically(
        f"SEER Blind Trial: {trial_id}  |  Train: {len(train_pairs)}  |  Test: {len(test_inputs)}  |  Max Attempts: {max_attempts}",
        pair_cards,
    )
    overview_img.save(overview_png)
    image_manifest["overview"] = str(overview_png)

    md_lines = [
        f"# SEER Blind Trial `{trial_id}`",
        "",
        f"- **Trial ID**: `{trial_id}`",
        f"- **Training Pairs**: `{len(train_pairs)}`",
        f"- **Blind Test Inputs**: `{len(test_inputs)}`",
        f"- **Max MCP Submissions**: `{max_attempts}` (strict binary `PASS` / `FAIL`, zero ground-truth leakage)",
        "",
        "## Visual Sensory Assets",
        f"- Full Overview Board: `{overview_png}`",
    ]
    for entry in image_manifest["train_pairs"]:
        md_lines.append(f"- Train Pair {entry['index']}: `{entry['pair_png']}`")
    for entry in image_manifest["test_inputs"]:
        md_lines.append(f"- Test Input {entry['index']}: `{entry['input_png']}`")

    md_lines.extend(["", "## Color Palette Legend", ""])
    palette_names = {
        0: "White/Bg",
        1: "Blue",
        2: "Red",
        3: "Green",
        4: "Yellow",
        5: "Gray",
        6: "Magenta",
        7: "Orange",
        8: "Azure",
        9: "Maroon",
    }
    md_lines.append(
        ", ".join(f"`{k}`={palette_names[k]} {COLOR_MAP[k]}" for k in sorted(palette_names))
    )

    md_lines.extend(["", "## Training Examples", ""])
    for idx, pair in enumerate(train_pairs):
        in_g = Grid(pair["input"])
        out_g = Grid(pair["output"])
        md_lines.extend(
            [
                f"### Train {idx}",
                f"- **Input** (`{in_g.height}x{in_g.width}`, colors `{_format_color_counts(pair['input'])}`):",
                "```text",
                in_g.to_string(),
                "```",
                f"- **Output** (`{out_g.height}x{out_g.width}`, colors `{_format_color_counts(pair['output'])}`):",
                "```text",
                out_g.to_string(),
                "```",
                "",
            ]
        )

    md_lines.extend(["## Blind Test Input(s)", ""])
    for idx, item in enumerate(test_inputs):
        tg = Grid(item["input"])
        md_lines.extend(
            [
                f"### Test {idx}",
                f"- **Input** (`{tg.height}x{tg.width}`, colors `{_format_color_counts(item['input'])}`):",
                "```text",
                tg.to_string(),
                "```",
                "",
            ]
        )

    (trial_dir / "README.md").write_text("\n".join(md_lines) + "\n", encoding="utf-8")
    return {
        "puzzle_json": str(puzzle_json_path),
        "readme_md": str(trial_dir / "README.md"),
        "images": image_manifest,
    }


def deal_trial(
    puzzle_spec: str,
    topology: str = "seer",
    match_id: str | None = None,
    max_attempts: int = 2,
    tasks_root: Path | str | None = None,
    vault_dir: Path | str | None = None,
    arena_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Deal a single blind puzzle bundle and seal its expected test outputs in the vault."""
    puzzle_path, corpus_label, puzzle_id = resolve_puzzle_path(puzzle_spec, tasks_root=tasks_root)
    raw = json.loads(puzzle_path.read_text(encoding="utf-8"))

    train_pairs = raw.get("train") or []
    test_pairs = raw.get("test") or []
    if not train_pairs or not test_pairs:
        raise ValueError(f"Puzzle {puzzle_path} must contain non-empty 'train' and 'test' lists.")

    expected_outputs: list[list[list[int]]] = []
    for idx, tpair in enumerate(test_pairs):
        if tpair.get("output") is None:
            raise ValueError(
                f"Puzzle {puzzle_path} test[{idx}] has no ground-truth 'output' for judging."
            )
        expected_outputs.append(tpair["output"])

    trial_id = f"trial_{secrets.token_hex(4)}"
    vdir = get_vault_dir(vault_dir)
    adir = get_arena_dir(arena_dir)

    safe_topo = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in topology)
    if match_id:
        trial_dir = adir / match_id / f"{safe_topo}_{trial_id}"
    else:
        trial_dir = adir / f"{safe_topo}_{trial_id}"

    bundle = render_trial_bundle(
        trial_id=trial_id,
        train_pairs=train_pairs,
        test_inputs=[{"input": tp["input"]} for tp in test_pairs],
        trial_dir=trial_dir,
        max_attempts=max_attempts,
    )

    vault_record = {
        "trial_id": trial_id,
        "match_id": match_id or "",
        "topology": topology,
        "created_at": dt.datetime.now(dt.UTC).isoformat(),
        "source_corpus": corpus_label,
        "source_puzzle_id": puzzle_id,
        "source_path": str(puzzle_path),
        "trial_dir": str(trial_dir),
        "bundle": bundle,
        "max_attempts": max_attempts,
        "status": "OPEN",
        "num_train": len(train_pairs),
        "num_test": len(test_pairs),
        "expected_test_outputs": expected_outputs,
        "attempts": [],
    }
    (vdir / f"{trial_id}.json").write_text(
        json.dumps(vault_record, indent=2) + "\n",
        encoding="utf-8",
    )

    return {
        "trial_id": trial_id,
        "match_id": match_id or "",
        "topology": topology,
        "trial_dir": str(trial_dir),
        "puzzle_json": bundle["puzzle_json"],
        "overview_png": bundle["images"]["overview"],
        "max_attempts": max_attempts,
        "num_train": len(train_pairs),
        "num_test": len(test_pairs),
    }


def deal_head_to_head(
    puzzle_spec: str,
    topologies: list[str] | None = None,
    max_attempts: int = 2,
    tasks_root: Path | str | None = None,
    vault_dir: Path | str | None = None,
    arena_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Deal independent anonymized trials on the exact same puzzle for multiple topologies."""
    selected = topologies or ["single-seer", "dreamer-coder"]
    stamp = dt.datetime.now(dt.UTC).strftime("%Y%m%d_%H%M%S")
    match_id = f"match_{stamp}_{secrets.token_hex(2)}"
    dealt = [
        deal_trial(
            puzzle_spec=puzzle_spec,
            topology=topo,
            match_id=match_id,
            max_attempts=max_attempts,
            tasks_root=tasks_root,
            vault_dir=vault_dir,
            arena_dir=arena_dir,
        )
        for topo in selected
    ]
    return {
        "match_id": match_id,
        "trials": dealt,
    }


def _load_vault_record(trial_id: str, vault_dir: Path | str | None = None) -> tuple[Path, dict[str, Any]]:
    """Load a sealed trial record from the vault."""
    clean_id = os.path.basename(trial_id.strip())
    record_path = get_vault_dir(vault_dir) / f"{clean_id}.json"
    if not record_path.is_file():
        raise KeyError(f"Unknown trial_id: '{trial_id}'")
    return record_path, json.loads(record_path.read_text(encoding="utf-8"))


def get_trial_status(trial_id: str, vault_dir: Path | str | None = None) -> dict[str, Any]:
    """Return zero-leakage status metadata for a dealt trial."""
    _, rec = _load_vault_record(trial_id, vault_dir=vault_dir)
    used = len(rec["attempts"])
    max_att = int(rec["max_attempts"])
    return {
        "trial_id": rec["trial_id"],
        "status": rec["status"],
        "attempts_used": used,
        "attempts_remaining": max(0, max_att - used),
        "max_attempts": max_att,
        "num_train": rec["num_train"],
        "num_test": rec["num_test"],
    }


def get_public_trial(trial_id: str, vault_dir: Path | str | None = None) -> dict[str, Any]:
    """Return full public puzzle data + image paths for ``trial_id`` with zero test leakage."""
    _, rec = _load_vault_record(trial_id, vault_dir=vault_dir)
    puzzle_json = Path(rec["bundle"]["puzzle_json"])
    puzzle_data = json.loads(puzzle_json.read_text(encoding="utf-8"))
    status = get_trial_status(trial_id, vault_dir=vault_dir)
    return {
        **status,
        "trial_dir": rec["trial_dir"],
        "readme_md": rec["bundle"]["readme_md"],
        "images": rec["bundle"]["images"],
        "train": puzzle_data["train"],
        "test": puzzle_data["test"],
    }


def normalize_predictions(
    predictions: Any,
    expected_num_test: int,
) -> list[list[list[int]]]:
    """Validate and normalize predicted test output grid(s) prior to consuming an attempt."""
    if isinstance(predictions, str):
        try:
            predictions = json.loads(predictions)
        except json.JSONDecodeError as exc:
            raise ValueError(f"predictions string is not valid JSON: {exc}") from exc

    if not isinstance(predictions, list) or not predictions:
        raise ValueError("predictions must be a non-empty list of 2D integer grids.")

    # Ergonomic normalization: if expected_num_test == 1 and caller passed a 2D grid [[int, ...], ...]
    if (
        expected_num_test == 1
        and isinstance(predictions[0], list)
        and predictions[0]
        and isinstance(predictions[0][0], int)
        and not isinstance(predictions[0][0], bool)
    ):
        predictions = [predictions]

    if len(predictions) != expected_num_test:
        raise ValueError(
            f"Expected {expected_num_test} predicted test grid(s), received {len(predictions)}."
        )

    normalized: list[list[list[int]]] = []
    for t_idx, grid in enumerate(predictions):
        if not isinstance(grid, list) or not grid:
            raise ValueError(f"Prediction[{t_idx}] must be a non-empty 2D list of rows.")
        row_len: int | None = None
        norm_grid: list[list[int]] = []
        for r_idx, row in enumerate(grid):
            if not isinstance(row, list) or not row:
                raise ValueError(f"Prediction[{t_idx}] row {r_idx} must be a non-empty list.")
            if row_len is None:
                row_len = len(row)
            elif len(row) != row_len:
                raise ValueError(
                    f"Prediction[{t_idx}] is ragged: row 0 has {row_len} cols, row {r_idx} has {len(row)}."
                )
            norm_row: list[int] = []
            for c_idx, cell in enumerate(row):
                if isinstance(cell, bool) or not isinstance(cell, int):
                    raise TypeError(
                        f"Prediction[{t_idx}][{r_idx}][{c_idx}] must be an integer 0..9, got {cell!r}."
                    )
                if not (0 <= cell <= 9):
                    raise ValueError(
                        f"Prediction[{t_idx}][{r_idx}][{c_idx}] out of ARC color range 0..9: {cell}."
                    )
                norm_row.append(int(cell))
            norm_grid.append(norm_row)
        normalized.append(norm_grid)

    return normalized


def _compute_private_metrics(
    predicted: list[list[list[int]]],
    expected: list[list[list[int]]],
) -> dict[str, Any]:
    """Compute private post-mortem accuracy metrics stored strictly inside the host vault."""
    per_test: list[dict[str, Any]] = []
    all_exact = True
    total_cells_sum = 0
    matching_cells_sum = 0

    for pred_g, exp_g in zip(predicted, expected, strict=True):
        p_h, p_w = len(pred_g), len(pred_g[0])
        e_h, e_w = len(exp_g), len(exp_g[0])
        shape_match = (p_h == e_h) and (p_w == e_w)
        exact = pred_g == exp_g
        if not exact:
            all_exact = False
        if shape_match:
            total = e_h * e_w
            matching = sum(
                1
                for r in range(e_h)
                for c in range(e_w)
                if pred_g[r][c] == exp_g[r][c]
            )
            acc = round(matching / total, 4) if total else 1.0
        else:
            total = e_h * e_w
            matching = 0
            acc = 0.0
        total_cells_sum += total
        matching_cells_sum += matching
        per_test.append(
            {
                "exact_match": exact,
                "shape_match": shape_match,
                "pred_shape": [p_h, p_w],
                "expected_shape": [e_h, e_w],
                "matching_cells": matching,
                "total_cells": total,
                "cell_accuracy": acc,
            }
        )

    overall_acc = (
        round(matching_cells_sum / total_cells_sum, 4) if total_cells_sum else 0.0
    )
    return {
        "exact_match": all_exact,
        "overall_cell_accuracy": overall_acc,
        "per_test": per_test,
    }


def submit_trial_predictions(
    trial_id: str,
    predictions: Any,
    natural_language_program: str = "",
    transform_code: str = "",
    agent_topology: str = "",
    vault_dir: Path | str | None = None,
) -> dict[str, Any]:
    """Judge submitted test prediction(s) with strict binary PASS/FAIL and attempt cap."""
    record_path, rec = _load_vault_record(trial_id, vault_dir=vault_dir)
    max_att = int(rec["max_attempts"])
    attempts = rec["attempts"]

    if rec["status"] == "PASSED":
        return {
            "trial_id": rec["trial_id"],
            "attempt": len(attempts),
            "max_attempts": max_att,
            "attempts_remaining": max(0, max_att - len(attempts)),
            "result": "PASS",
            "status": "PASSED",
            "already_solved": True,
        }

    if len(attempts) >= max_att:
        rec["status"] = "EXHAUSTED"
        record_path.write_text(json.dumps(rec, indent=2) + "\n", encoding="utf-8")
        return {
            "trial_id": rec["trial_id"],
            "attempt": len(attempts),
            "max_attempts": max_att,
            "attempts_remaining": 0,
            "result": "FAIL",
            "status": "EXHAUSTED",
            "message": f"Maximum attempts ({max_att}) exhausted.",
        }

    norm_preds = normalize_predictions(predictions, expected_num_test=int(rec["num_test"]))
    expected = rec["expected_test_outputs"]
    private_metrics = _compute_private_metrics(norm_preds, expected)
    passed = bool(private_metrics["exact_match"])

    attempt_num = len(attempts) + 1
    attempts.append(
        {
            "attempt": attempt_num,
            "submitted_at": dt.datetime.now(dt.UTC).isoformat(),
            "agent_topology": agent_topology or rec.get("topology", ""),
            "result": "PASS" if passed else "FAIL",
            "natural_language_program": natural_language_program,
            "transform_code": transform_code,
            "predictions": norm_preds,
            "private_metrics": private_metrics,
        }
    )

    if passed:
        rec["status"] = "PASSED"
    elif attempt_num >= max_att:
        rec["status"] = "EXHAUSTED"
    else:
        rec["status"] = "OPEN"

    record_path.write_text(json.dumps(rec, indent=2) + "\n", encoding="utf-8")

    return {
        "trial_id": rec["trial_id"],
        "attempt": attempt_num,
        "max_attempts": max_att,
        "attempts_remaining": max(0, max_att - attempt_num),
        "result": "PASS" if passed else "FAIL",
        "status": rec["status"],
    }


def _load_transform_callable(solution_py: Path) -> Callable[[list[list[int]]], Any]:
    """Dynamically load ``transform(grid)`` from a candidate Python file."""
    spec = importlib.util.spec_from_file_location("seer_candidate_solution", solution_py)
    if spec is None or spec.loader is None:
        raise ImportError(f"Unable to load module spec from {solution_py}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    fn = getattr(module, "transform", None)
    if not callable(fn):
        raise TypeError(f"{solution_py} does not define a callable `transform(grid)`.")
    return fn


def _coerce_grid_output(raw_out: Any) -> list[list[int]]:
    """Convert numpy array or list-of-lists output from ``transform()`` into pure ``list[list[int]]``."""
    if hasattr(raw_out, "tolist"):
        raw_out = raw_out.tolist()
    return normalize_predictions([raw_out], expected_num_test=1)[0]


def verify_solution_on_trial(
    puzzle_json_path: Path | str,
    solution_py_path: Path | str,
    render_visuals: bool = True,
) -> dict[str, Any]:
    """Verify ``solution.py:transform(grid)`` against public training pairs and render test predictions.

    Operates strictly on the public ``puzzle.json`` inside ``trial_dir`` (zero vault access).
    """
    p_path = Path(puzzle_json_path).resolve()
    s_path = Path(solution_py_path).resolve()
    puzzle = json.loads(p_path.read_text(encoding="utf-8"))
    images_dir = p_path.parent / "images"
    images_dir.mkdir(parents=True, exist_ok=True)

    transform_fn = _load_transform_callable(s_path)

    train_reports: list[dict[str, Any]] = []
    all_train_passed = True

    for pair in puzzle["train"]:
        idx = int(pair["index"])
        inp = copy.deepcopy(pair["input"])
        expected = pair["output"]
        try:
            raw_pred = transform_fn(inp)
            pred = _coerce_grid_output(raw_pred)
        except Exception as exc:  # noqa: BLE001
            all_train_passed = False
            train_reports.append(
                {
                    "index": idx,
                    "passed": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "traceback": traceback.format_exc(),
                }
            )
            continue

        metrics = _compute_private_metrics([pred], [expected])["per_test"][0]
        passed = bool(metrics["exact_match"])
        if not passed:
            all_train_passed = False

        diff_png = ""
        if render_visuals and not passed:
            diff_path = images_dir / f"train_{idx:02d}_candidate_diff.png"
            dcard = render_pair_card(
                f"Train {idx} Mismatch",
                pair["input"],
                pred,
                left_label="Input",
                right_label="Predicted",
                third_grid=expected,
                third_label="Expected",
            )
            dcard.save(diff_path)
            diff_png = str(diff_path)

        report_entry: dict[str, Any] = {
            "index": idx,
            "passed": passed,
            "pred_shape": metrics["pred_shape"],
            "expected_shape": metrics["expected_shape"],
            "cell_accuracy": metrics["cell_accuracy"],
        }
        if not passed:
            report_entry["predicted"] = pred
            report_entry["expected"] = expected
            if diff_png:
                report_entry["diff_png"] = diff_png
        train_reports.append(report_entry)

    test_predictions: list[list[list[int]]] = []
    test_reports: list[dict[str, Any]] = []
    test_exec_ok = True

    for item in puzzle["test"]:
        idx = int(item["index"])
        inp = copy.deepcopy(item["input"])
        try:
            raw_pred = transform_fn(inp)
            pred = _coerce_grid_output(raw_pred)
            test_predictions.append(pred)
            pred_png = ""
            if render_visuals:
                pred_card_path = images_dir / f"test_{idx:02d}_pred.png"
                pcard = render_pair_card(
                    f"Candidate Test {idx} Prediction",
                    item["input"],
                    pred,
                    left_label="Test Input",
                    right_label="Predicted Output",
                )
                pcard.save(pred_card_path)
                pred_png = str(pred_card_path)
            test_reports.append(
                {
                    "index": idx,
                    "ok": True,
                    "pred_shape": [len(pred), len(pred[0])],
                    "pred_colors": _format_color_counts(pred),
                    "pred_png": pred_png,
                }
            )
        except Exception as exc:  # noqa: BLE001
            test_exec_ok = False
            test_reports.append(
                {
                    "index": idx,
                    "ok": False,
                    "error": f"{type(exc).__name__}: {exc}",
                    "traceback": traceback.format_exc(),
                }
            )

    predictions_file = ""
    if test_exec_ok and len(test_predictions) == len(puzzle["test"]):
        pred_json_path = p_path.parent / "predictions.json"
        pred_json_path.write_text(
            json.dumps(
                {
                    "trial_id": puzzle["trial_id"],
                    "train_passed": all_train_passed,
                    "predictions": test_predictions,
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
        predictions_file = str(pred_json_path)

    return {
        "trial_id": puzzle["trial_id"],
        "train_passed": all_train_passed,
        "train_passed_count": sum(1 for r in train_reports if r.get("passed")),
        "train_total": len(train_reports),
        "train_reports": train_reports,
        "test_exec_ok": test_exec_ok,
        "test_reports": test_reports,
        "predictions_file": predictions_file,
        "predictions": test_predictions if test_exec_ok else [],
    }


def load_scoreboard_records(
    match_id: str | None = None,
    vault_dir: Path | str | None = None,
) -> list[dict[str, Any]]:
    """Load vault records (optionally filtered by ``match_id``) sorted by creation time."""
    vdir = get_vault_dir(vault_dir)
    records: list[dict[str, Any]] = []
    for path in sorted(vdir.glob("trial_*.json")):
        try:
            rec = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            continue
        if match_id and rec.get("match_id") != match_id:
            continue
        records.append(rec)
    records.sort(key=lambda r: (r.get("created_at", ""), r.get("trial_id", "")))
    return records


def print_scoreboard(
    match_id: str | None = None,
    vault_dir: Path | str | None = None,
    as_json: bool = False,
) -> None:
    """Render a host-side reveal scoreboard comparing topologies across dealt trials."""
    records = load_scoreboard_records(match_id=match_id, vault_dir=vault_dir)
    if as_json:
        print(json.dumps(records, indent=2))
        return

    console = Console()
    table = Table(title=f"SEER MCP Arena Scoreboard{f' ({match_id})' if match_id else ''}")
    table.add_column("Match", style="dim")
    table.add_column("Source Puzzle", style="cyan")
    table.add_column("Topology", style="magenta")
    table.add_column("Trial ID", style="yellow")
    table.add_column("Status", justify="center")
    table.add_column("Attempts", justify="right")
    table.add_column("Best Test Cell Acc", justify="right")
    table.add_column("NL Program / Code", justify="right")

    for rec in records:
        attempts = rec.get("attempts") or []
        best_acc = max(
            (a.get("private_metrics", {}).get("overall_cell_accuracy", 0.0) for a in attempts),
            default=0.0,
        )
        latest = attempts[-1] if attempts else {}
        nl_words = len((latest.get("natural_language_program") or "").split())
        code_lines = len((latest.get("transform_code") or "").splitlines())
        status = rec.get("status", "OPEN")
        status_styled = (
            "[bold green]PASSED[/bold green]"
            if status == "PASSED"
            else ("[bold red]EXHAUSTED[/bold red]" if status == "EXHAUSTED" else "[yellow]OPEN[/yellow]")
        )
        table.add_row(
            rec.get("match_id") or "-",
            f"{rec.get('source_corpus')}/{rec.get('source_puzzle_id')}",
            rec.get("topology", "-"),
            rec["trial_id"],
            status_styled,
            f"{len(attempts)}/{rec.get('max_attempts', 2)}",
            f"{best_acc * 100:.1f}%" if attempts else "-",
            f"{nl_words}w / {code_lines}L" if attempts else "-",
        )
    console.print(table)


def register_antigravity_mcp(server_bin: str | None = None) -> list[str]:
    """Register the ``seer`` stdio MCP server in Antigravity's ``mcp_config.json`` files."""
    cmd_path = server_bin or str(Path(sys.executable).parent / "seer-mcp")
    targets = [
        Path.home() / ".gemini" / "antigravity" / "mcp_config.json",
        Path.home() / ".gemini" / "config" / "mcp_config.json",
    ]
    updated: list[str] = []
    for cfg_path in targets:
        if not cfg_path.parent.is_dir():
            continue
        data: dict[str, Any] = {"mcpServers": {}}
        if cfg_path.is_file():
            try:
                data = json.loads(cfg_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                data = {"mcpServers": {}}
        servers = data.setdefault("mcpServers", {})
        servers["seer"] = {
            "command": cmd_path,
            "args": [],
        }
        cfg_path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        updated.append(str(cfg_path))
    return updated


def main(argv: list[str] | None = None) -> int:
    """CLI entry point for ``seer-arena``."""
    parser = argparse.ArgumentParser(
        prog="seer-arena",
        description="SEER MCP blind puzzle dealer, training verifier, and host scoreboard.",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_deal = sub.add_parser("deal", help="Deal blind puzzle trial(s) into arena_runs/.")
    p_deal.add_argument("puzzle", help="Puzzle spec (e.g. 00d62c1b or ConceptARC/Center/Center1).")
    p_deal.add_argument(
        "--topologies",
        nargs="+",
        default=["single-seer", "dreamer-coder"],
        help="Agent topologies to deal independent blind trials for.",
    )
    p_deal.add_argument("--max-attempts", type=int, default=2)

    p_verify = sub.add_parser(
        "verify-train",
        help="Verify candidate solution.py against training pairs in puzzle.json and render test prediction.",
    )
    p_verify.add_argument("puzzle_json", help="Path to public puzzle.json in trial_dir.")
    p_verify.add_argument("solution_py", help="Path to Python file defining transform(grid).")

    p_score = sub.add_parser("scoreboard", help="Host-only reveal of sealed match outcomes.")
    p_score.add_argument("--match", default=None, help="Filter by match_id.")
    p_score.add_argument("--json", action="store_true", help="Emit raw JSON records.")

    p_reg = sub.add_parser("register-mcp", help="Register seer-mcp in Antigravity mcp_config.json.")
    p_reg.add_argument("--bin", default=None, help="Explicit path to seer-mcp executable.")

    args = parser.parse_args(argv)
    if args.cmd == "deal":
        if len(args.topologies) == 1:
            out = deal_trial(
                puzzle_spec=args.puzzle,
                topology=args.topologies[0],
                max_attempts=args.max_attempts,
            )
        else:
            out = deal_head_to_head(
                puzzle_spec=args.puzzle,
                topologies=args.topologies,
                max_attempts=args.max_attempts,
            )
        print(json.dumps(out, indent=2))
        return 0

    if args.cmd == "verify-train":
        report = verify_solution_on_trial(args.puzzle_json, args.solution_py)
        print(json.dumps(report, indent=2))
        return 0 if (report["train_passed"] and report["test_exec_ok"]) else 1

    if args.cmd == "scoreboard":
        print_scoreboard(match_id=args.match, as_json=args.json)
        return 0

    if args.cmd == "register-mcp":
        paths = register_antigravity_mcp(server_bin=args.bin)
        print(json.dumps({"registered_in": paths}, indent=2))
        return 0

    return 1


if __name__ == "__main__":
    sys.exit(main())
