"""Package initialization for GEOMETOR SEER."""

from __future__ import annotations

from typing import Any

__version__ = "0.1.0"

__all__ = ["Seer", "Tasks", "__version__"]


def __getattr__(name: str) -> Any:
    if name == "Seer":
        from geometor.seer.seer import Seer

        return Seer
    if name == "Tasks":
        from geometor.seer.tasks.tasks import Tasks

        return Tasks
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")

