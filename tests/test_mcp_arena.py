"""Unit and stdio MCP integration tests for SEER Blind Puzzle Arena (`arena` & `mcp_server`)."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from PIL import Image

from geometor.seer.arena import (
    deal_head_to_head,
    deal_trial,
    get_public_trial,
    get_trial_status,
    load_scoreboard_records,
    submit_trial_predictions,
    verify_solution_on_trial,
)
from geometor.seer.mcp_server import call_mcp_stdio


@pytest.fixture()
def sample_puzzle_file(tmp_path: Path) -> Path:
    """Create a synthetic 2-train, 1-test ARC-style puzzle (color inversion 1 <-> 2)."""
    corpus_dir = tmp_path / "tasks" / "ARCv1" / "training"
    corpus_dir.mkdir(parents=True)
    puzzle_path = corpus_dir / "deadbeef.json"
    puzzle_data = {
        "train": [
            {
                "input": [[1, 0], [0, 2]],
                "output": [[2, 0], [0, 1]],
            },
            {
                "input": [[2, 2, 0], [1, 0, 1]],
                "output": [[1, 1, 0], [2, 0, 2]],
            },
        ],
        "test": [
            {
                "input": [[0, 1, 2], [2, 1, 0]],
                "output": [[0, 2, 1], [1, 2, 0]],
            }
        ],
    }
    puzzle_path.write_text(json.dumps(puzzle_data), encoding="utf-8")
    return puzzle_path


def test_blind_bundle_has_zero_ground_truth_or_id_leakage(
    tmp_path: Path,
    sample_puzzle_file: Path,
) -> None:
    """Ensure dealt public files strip all test outputs and hide the source puzzle ID."""
    vault_dir = tmp_path / "vault"
    arena_dir = tmp_path / "arena"
    tasks_root = tmp_path / "tasks"

    match = deal_head_to_head(
        puzzle_spec="deadbeef",
        topologies=["single-seer", "dreamer-coder"],
        max_attempts=2,
        tasks_root=tasks_root,
        vault_dir=vault_dir,
        arena_dir=arena_dir,
    )
    assert len(match["trials"]) == 2
    t0, t1 = match["trials"]
    assert t0["trial_id"] != t1["trial_id"]
    assert "deadbeef" not in t0["trial_id"]
    assert "deadbeef" not in t1["trial_id"]

    for dealt in match["trials"]:
        trial_dir = Path(dealt["trial_dir"])
        puzzle_text = (trial_dir / "puzzle.json").read_text(encoding="utf-8")
        readme_text = (trial_dir / "README.md").read_text(encoding="utf-8")
        assert "deadbeef" not in puzzle_text
        assert "deadbeef" not in readme_text

        puzzle_json = json.loads(puzzle_text)
        assert len(puzzle_json["train"]) == 2
        assert len(puzzle_json["test"]) == 1
        assert "output" not in puzzle_json["test"][0]

        overview = Image.open(dealt["overview_png"])
        assert overview.width > 100 and overview.height > 100


def test_verify_solution_on_trial_pass_and_fail(
    tmp_path: Path,
    sample_puzzle_file: Path,
) -> None:
    """Verify training harness catches training mismatches and renders candidate predictions."""
    dealt = deal_trial(
        puzzle_spec=str(sample_puzzle_file),
        vault_dir=tmp_path / "vault",
        arena_dir=tmp_path / "arena",
    )
    trial_dir = Path(dealt["trial_dir"])

    bad_sol = trial_dir / "bad_solution.py"
    bad_sol.write_text(
        "def transform(grid):\n    return [[0 for _ in row] for row in grid]\n",
        encoding="utf-8",
    )
    bad_report = verify_solution_on_trial(dealt["puzzle_json"], bad_sol)
    assert bad_report["train_passed"] is False
    assert bad_report["train_passed_count"] == 0
    assert Path(bad_report["train_reports"][0]["diff_png"]).is_file()

    good_sol = trial_dir / "good_solution.py"
    good_sol.write_text(
        "def transform(grid):\n"
        "    swap = {1: 2, 2: 1}\n"
        "    return [[swap.get(c, c) for c in row] for row in grid]\n",
        encoding="utf-8",
    )
    good_report = verify_solution_on_trial(dealt["puzzle_json"], good_sol)
    assert good_report["train_passed"] is True
    assert good_report["train_passed_count"] == 2
    assert good_report["predictions"] == [[[0, 2, 1], [1, 2, 0]]]
    assert Path(good_report["test_reports"][0]["pred_png"]).is_file()
    assert Path(good_report["predictions_file"]).is_file()


def test_stdio_mcp_submission_strict_two_attempt_protocol(
    tmp_path: Path,
    sample_puzzle_file: Path,
) -> None:
    """Test real subprocess stdio JSON-RPC MCP calls, schema validation, and 2-attempt cap."""
    vault_dir = tmp_path / "vault"
    arena_dir = tmp_path / "arena"

    dealt = deal_trial(
        puzzle_spec=str(sample_puzzle_file),
        topology="single-seer",
        max_attempts=2,
        vault_dir=vault_dir,
        arena_dir=arena_dir,
    )
    trial_id = dealt["trial_id"]
    env = {
        **os.environ,
        "SEER_VAULT_DIR": str(vault_dir),
        "SEER_ARENA_DIR": str(arena_dir),
    }

    pub = call_mcp_stdio("seer_get_trial", {"trial_id": trial_id}, env=env)
    assert pub["trial_id"] == trial_id
    assert pub["attempts_remaining"] == 2
    assert "output" not in pub["test"][0]
    assert "expected_test_outputs" not in json.dumps(pub)

    # Malformed grid (out-of-range color 99) must NOT consume an attempt
    with pytest.raises(RuntimeError, match="out of ARC color range"):
        call_mcp_stdio(
            "seer_submit_trial",
            {"trial_id": trial_id, "predictions": [[[99, 0]]]},
            env=env,
        )
    assert get_trial_status(trial_id, vault_dir=vault_dir)["attempts_used"] == 0

    # Attempt 1: Wrong prediction -> strict FAIL with zero ground-truth hints
    att1 = call_mcp_stdio(
        "seer_submit_trial",
        {
            "trial_id": trial_id,
            "predictions": [[[0, 1, 2], [2, 1, 0]]],
            "natural_language_program": "Identity transform hypothesis.",
            "transform_code": "def transform(g): return g",
            "agent_topology": "single-seer",
        },
        env=env,
    )
    assert att1 == {
        "trial_id": trial_id,
        "attempt": 1,
        "max_attempts": 2,
        "attempts_remaining": 1,
        "result": "FAIL",
        "status": "OPEN",
    }

    # Attempt 2: Correct prediction -> PASS
    att2 = call_mcp_stdio(
        "seer_submit_trial",
        {
            "trial_id": trial_id,
            "predictions": [[[0, 2, 1], [1, 2, 0]]],
            "natural_language_program": "Swap colors 1 and 2 while preserving 0.",
            "transform_code": "def transform(g): return [[{1:2,2:1}.get(x,x) for x in r] for r in g]",
            "agent_topology": "single-seer",
        },
        env=env,
    )
    assert att2 == {
        "trial_id": trial_id,
        "attempt": 2,
        "max_attempts": 2,
        "attempts_remaining": 0,
        "result": "PASS",
        "status": "PASSED",
    }

    records = load_scoreboard_records(vault_dir=vault_dir)
    assert len(records) == 1
    assert records[0]["status"] == "PASSED"
    assert records[0]["attempts"][1]["private_metrics"]["overall_cell_accuracy"] == 1.0


def test_exhausted_attempts_reject_further_submissions(
    tmp_path: Path,
    sample_puzzle_file: Path,
) -> None:
    """Confirm that two failed submissions lock the trial in EXHAUSTED state."""
    vault_dir = tmp_path / "vault"
    arena_dir = tmp_path / "arena"
    dealt = deal_trial(
        puzzle_spec=str(sample_puzzle_file),
        max_attempts=2,
        vault_dir=vault_dir,
        arena_dir=arena_dir,
    )
    tid = dealt["trial_id"]

    r1 = submit_trial_predictions(tid, [[[0, 0, 0], [0, 0, 0]]], vault_dir=vault_dir)
    assert r1["result"] == "FAIL" and r1["status"] == "OPEN"

    r2 = submit_trial_predictions(tid, [[[1, 1, 1], [1, 1, 1]]], vault_dir=vault_dir)
    assert r2["result"] == "FAIL" and r2["status"] == "EXHAUSTED"

    r3 = submit_trial_predictions(tid, [[[0, 2, 1], [1, 2, 0]]], vault_dir=vault_dir)
    assert r3["result"] == "FAIL" and r3["status"] == "EXHAUSTED"
    assert get_public_trial(tid, vault_dir=vault_dir)["attempts_used"] == 2
