"""Where the bench keeps what is not in the repository (datasets, Harbor jobs, results), and paths relative to it.

Item lists and gate results name an item's directory relative to BENCH_HOME, so the files in the repository hold no
machine's home directory. A list written before that names absolute paths; `resolve` reads both.
"""
from pathlib import Path

BENCH_HOME = Path.home() / ".pivot-dev" / "bench"


def resolve(path: str) -> Path:
    """An item's `src` (or any path a list records) as a directory on this machine."""
    return BENCH_HOME / path


def relative(path: Path | str, root: Path = BENCH_HOME) -> str:
    """`path` relative to `root` when it is an absolute path under it, else as given, for writing into a list or a
    result."""
    path = Path(path)
    if not path.is_absolute():
        return str(path)
    resolved, root = path.resolve(), root.resolve()
    return str(resolved.relative_to(root)) if resolved.is_relative_to(root) else str(path)
