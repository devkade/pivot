#!/usr/bin/env python3
"""SWE-Bench Pro V2 -> Terminal-Bench 4.1 style Harbor items for bench/bundle/make_bundle.py (issue 04).

Each item is written as a `kind: "harbor"` task directory, the layout make_bundle.py consumes unchanged:

  instruction.md            the PR description, requirements and new interfaces, from the dataset row
  environment/Dockerfile    FROM the row's docker_image, git history replaced by one orphan commit of the base tree, WORKDIR /app
  solution/solve.sh         applies solution/gold_patch.diff (the oracle arm)
  solution/gold_patch.diff  row `patch` (never copied into environment/)
  tests/Dockerfile          FROM the same docker_image, COPY . /tests/
  tests/test.sh             moves HEAD back to refs/bench-base, then runs release_test.sh
  tests/release_test.sh     the release's verifier: restore test files, apply test_patch, run, score
  tests/run_script.sh       the release's per-instance test command
  tests/parser.py           the release's per-instance output parser
  tests/config.json         fail_to_pass / pass_to_pass / selected_test_files_to_run from the row
  tests/test_patch.patch    row `test_patch`

Sources, cross-checked against each other (both are release 2.0.0):
  * Hugging Face `ScaleAI/SWE-bench_Pro`, config `default` (V2, 642 rows) for the data columns.
  * github.com/scaleapi/SWE-bench_Pro-os `v2/tasks/<instance_id>/` for the three verifier scripts, which are
    per-instance code and not dataset columns; every copied script is checked against `v2/SHA256SUMS`.

The verifier scores 1 only when every fail_to_pass and every pass_to_pass test is reported PASSED by the
instance's own parser; a test that is absent, skipped or errored is not passed. Nothing in the tests image
reads the agent's log directory, and the tests image contains no gold patch.

usage:
  swebench_pro_v2.py build --out DIR [--instances ID ...] [--lang python|go|js|ts] [--limit N] [--seed N]
  swebench_pro_v2.py record --items ITEMS.json --results bench/gate/results --out PASSED.json

`build` writes DIR/<instance_id>/ per item plus DIR/items.json (make_bundle spec items) and DIR/spec.json
(a one-bundle spec holding them all). `record` reads the `bench/gate/gate.py` result files of those item
names and keeps the ones that passed the gate: oracle 1, nop 0.
"""
import argparse
import hashlib
import json
import random
import re
import shutil
import subprocess
import sys
import textwrap
import tomllib
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = Path.home() / ".pivot-dev" / "bench" / "data" / "swe-pro-v2"
sys.path.insert(0, str(ROOT / "bench"))
from bench_home import relative  # noqa: E402
PARQUET = "https://huggingface.co/api/datasets/ScaleAI/SWE-bench_Pro/parquet/default/test/0.parquet"
HARNESS_REPO = "https://github.com/scaleapi/SWE-bench_Pro-os.git"
TASKS = "v2/tasks"
# The release publishes linux/amd64 only; the host may be arm64, where OrbStack emulates it.
PLATFORM = "linux/amd64"

INSTRUCTION = """\
A code repository is available in the `{workdir}` directory. Your task is to implement the changes necessary to satisfy the following Pull Request (PR) description:

<pr_description>
{problem_statement}

## Requirements
{requirements}

## New Interfaces
{interface}
</pr_description>

Constraints:
* Do not reference, look up, or copy existing solutions, external PRs, or online workarounds. The implementation must be entirely your own independent work.
"""

SOLVE = """\
#!/bin/bash
set -euo pipefail

# Apply the gold (reference) solution patch — source files only.
cd {workdir} 2>/dev/null || {{ echo "ERROR: {workdir} does not exist"; exit 1; }}

git apply --verbose /solution/gold_patch.diff || patch --fuzz=5 -p1 -i /solution/gold_patch.diff
"""

VERIFY = """\
#!/bin/bash
cd {workdir}
git reset -q --soft refs/bench-base 2>/dev/null || git reset -q --soft "$(git rev-list --max-parents=0 HEAD | tail -1)" || {{ echo "ERROR: cannot move HEAD to the base commit"; exit 1; }}
exec bash /tests/release_test.sh
"""

# The image's repository is one orphan commit holding the base tree (ref refs/bench-base): no ancestry, ref, remote
# or unreachable object survives, because an item whose fix partly reverts its base commit leaked the answer through HEAD^.
# The agent's tree reaches the verifier through Harbor's artifact upload, which re-owns it; git refuses a
# repository owned by another uid unless it is declared safe, and the release verifier's test-space restore is a
# silent no-op without it.
GIT_SAFE = "RUN git config --system --add safe.directory '*'" + "\n"

HISTORY_CUT = """\
RUN set -eux; git config --system --add safe.directory '*'; cd {workdir}; \\
    git checkout -q -f {base_commit}; \\
    git branch -q -D bench-base || true; \\
    git checkout -q --orphan bench-base; \\
    if [ -n "$(git ls-files | head -n 1)" ]; then empty=; else empty=--allow-empty; fi; \\
    git -c user.name=bench -c user.email=bench@localhost -c commit.gpgsign=false commit -q --no-verify $empty -m "bench base"; \\
    git update-ref refs/bench-base HEAD; \\
    for r in $(git for-each-ref --format='%(refname)' | grep -v -e '^refs/heads/bench-base$' -e '^refs/bench-base$'); do git update-ref -d "$r"; done; \\
    for r in $(git remote); do git remote remove "$r"; done; \\
    rm -f .git/ORIG_HEAD .git/FETCH_HEAD .git/MERGE_HEAD .git/packed-refs.lock; \\
    git reflog expire --expire=now --all; \\
    git gc -q --prune=now; \\
    test "$(git rev-list --all | wc -l)" -eq 1; \\
    ! git cat-file -e {base_commit}
"""


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def rows(cache: Path) -> list[dict]:
    """The V2 rows, from the cached parquet (downloaded once)."""
    cache.parent.mkdir(parents=True, exist_ok=True)
    if not cache.exists():
        tmp = cache.with_suffix(".part")
        urllib.request.urlretrieve(PARQUET, tmp)
        tmp.rename(cache)
    import pyarrow.parquet as pq

    return pq.read_table(cache).to_pylist()


def harness(dest: Path) -> Path:
    """A checkout of SWE-Bench_Pro-os, which holds the per-instance verifier scripts."""
    if not (dest / TASKS).is_dir():
        subprocess.run(["git", "clone", "-q", "--depth", "1", HARNESS_REPO, str(dest)], check=True)
    return dest


def checksums(repo: Path) -> dict[str, str]:
    sums = {}
    for line in (repo / "v2" / "SHA256SUMS").read_text(encoding="utf-8").splitlines():
        digest, _, path = line.partition("  ")
        sums[path.strip()] = digest.strip()
    return sums


def lists(value) -> list[str]:
    """config.json values are lists, or Python/JSON literals of a list."""
    if isinstance(value, list):
        return value
    import ast

    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return ast.literal_eval(value)


def item_name(row: dict) -> str:
    repo = re.sub(r"[^a-z0-9]+", "-", row["repo"].split("/")[-1].lower()).strip("-")
    return f"swe-pro-v2-{repo}-{row['base_commit'][:8]}"


def workdir_of(instruction: str) -> str:
    return "/testbed" if "`/testbed`" in instruction else "/app"


def write_item(row: dict, out: Path, repo: Path, sums: dict[str, str]) -> dict:
    iid = row["instance_id"]
    src = repo / TASKS / iid
    if not src.is_dir():
        raise SystemExit(f"{iid}: no {TASKS}/{iid} in the release checkout")
    item = out / iid
    if item.exists():
        raise SystemExit(f"{item} already exists")
    try:
        return _write_item(row, src, item, sums)
    except BaseException:
        shutil.rmtree(item, ignore_errors=True)
        raise


def _write_item(row: dict, src: Path, item: Path, sums: dict[str, str]) -> dict:
    iid = row["instance_id"]

    # The release's instruction is the graded text; the row's three columns must all be inside it.
    instruction = (src / "instruction.md").read_text(encoding="utf-8")
    for field in ("problem_statement", "requirements", "interface"):
        for block in (b.strip() for b in row[field].split("\n\n")):
            if block and block[:60] not in instruction:
                raise SystemExit(f"{iid}: instruction.md lacks {field} block {block[:60]!r}")
    workdir = workdir_of(instruction)

    (item / "environment").mkdir(parents=True)
    (item / "solution").mkdir()
    (item / "tests").mkdir()

    (item / "instruction.md").write_text(instruction, encoding="utf-8")
    # The item's time budget, as the release sets it for an agent (bench/bundle/make_bundle.py reads `[agent]`).
    budget = tomllib.loads((src / "task.toml").read_text(encoding="utf-8"))["agent"]["timeout_sec"]
    (item / "task.toml").write_text(f"[agent]\ntimeout_sec = {float(budget)}\n", encoding="utf-8")

    # Agent side: the row's image, history reduced to one orphan commit of the base tree, nothing else changed.
    (item / "environment" / "Dockerfile").write_text(
        f"FROM --platform={PLATFORM} {row['docker_image']}\n"
        + f"WORKDIR {workdir}\n"
        + HISTORY_CUT.format(workdir=workdir, base_commit=row["base_commit"]),
        encoding="utf-8",
    )

    (item / "solution" / "gold_patch.diff").write_text(row["patch"], encoding="utf-8")
    (item / "solution" / "solve.sh").write_text(SOLVE.format(workdir=workdir), encoding="utf-8")
    (item / "solution" / "solve.sh").chmod(0o755)

    # Verifier side: the release's three scripts, byte-identical to the published (SHA256SUMS) tree.
    for name in ("test.sh", "run_script.sh", "parser.py"):
        released = src / "tests" / name
        digest = sha256(released)
        if sums.get(f"tasks/{iid}/tests/{name}") != digest:
            raise SystemExit(f"{iid}: {name} does not match v2/SHA256SUMS")
        (item / "tests" / ("release_test.sh" if name == "test.sh" else name)).write_bytes(released.read_bytes())
    # The release restores test files to HEAD, taking HEAD to be the base commit; its own harness grades the
    # agent's diff against base, so a commit the agent made does not count. Here the agent's repository is
    # carried whole, so a commit moves HEAD, the restore keeps the agent's test edits and test_patch no
    # longer applies. Put HEAD back on the base; the working tree stays as the agent left it.
    (item / "tests" / "test.sh").write_text(VERIFY.format(workdir=workdir), encoding="utf-8")
    for name in ("test.sh", "release_test.sh", "run_script.sh"):
        (item / "tests" / name).chmod(0o755)

    # The graded lists: the release's config.json must agree with the row's columns.
    config = {
        "fail_to_pass": lists(row["fail_to_pass"]),
        "pass_to_pass": lists(row["pass_to_pass"]),
        "selected_test_files_to_run": lists(row["selected_test_files_to_run"]),
    }
    published = json.loads((src / "tests" / "config.json").read_text(encoding="utf-8"))
    for key, value in config.items():
        if sorted(lists(published[key])) != sorted(value):
            raise SystemExit(f"{iid}: row {key} disagrees with the release's config.json")
    (item / "tests" / "config.json").write_text(json.dumps(config, indent=1) + "\n", encoding="utf-8")

    (item / "tests" / "test_patch.patch").write_text(row["test_patch"], encoding="utf-8")
    if (src / "tests" / "test_patch.patch").read_text(encoding="utf-8").strip() != row["test_patch"].strip():
        raise SystemExit(f"{iid}: row test_patch disagrees with the release's test_patch.patch")

    # Harbor builds the verifier image from this context and does not upload tests: they must be inside it.
    (item / "tests" / "Dockerfile").write_text(
        f"FROM --platform={PLATFORM} {row['docker_image']}\n"
        + GIT_SAFE
        + f"COPY . /tests/\nWORKDIR {workdir}\n",
        encoding="utf-8",
    )

    return {"name": item_name(row), "kind": "harbor", "src": relative(item), "workdir": workdir}


def build(args) -> None:
    out = Path(args.out).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    repo = harness(DATA / "SWE-bench_Pro-os")
    sums = checksums(repo)
    all_rows = rows(DATA / "default.parquet")

    chosen = all_rows
    if args.instances:
        want = set(args.instances)
        chosen = [r for r in chosen if r["instance_id"] in want]
        missing = want - {r["instance_id"] for r in chosen}
        if missing:
            raise SystemExit(f"not in the dataset: {sorted(missing)}")
    if args.lang:
        chosen = [r for r in chosen if r["repo_language"] in args.lang.split(",")]
    if args.limit:
        if args.seed is not None:
            random.Random(args.seed).shuffle(chosen)
        chosen = chosen[: args.limit]

    items = [write_item(row, out, repo, sums) for row in chosen]
    names = [i["name"] for i in items]
    if len(set(names)) != len(names):
        raise SystemExit(f"duplicate item names: {names}")
    (out / "items.json").write_text(json.dumps(items, indent=1) + "\n", encoding="utf-8")
    (out / "spec.json").write_text(
        json.dumps({"name": f"swe-pro-v2-{len(items)}", "items": items}, indent=1) + "\n", encoding="utf-8"
    )
    for item in items:
        print(f"{item['name']}  {item['workdir']}  {item['src']}")
    print(f"{len(items)} item(s) -> {out}/items.json, {out}/spec.json")


def record(args) -> None:
    """Keep the items whose gate result is oracle 1 and nop 0."""
    items = json.loads(Path(args.items).read_text(encoding="utf-8"))
    results = Path(args.results)
    kept, dropped = [], []
    for item in items:
        path = results / f"{item['name']}.json"
        if not path.exists():
            dropped.append((item["name"], "no gate result"))
            continue
        gate = json.loads(path.read_text(encoding="utf-8"))
        oracle, nop = gate.get("oracle"), gate.get("nop")
        if oracle == 1 and nop == 0:
            kept.append({k: item[k] for k in ("name", "kind", "src", "workdir")})
        else:
            dropped.append((item["name"], f"oracle={oracle} nop={nop}"))
    Path(args.out).write_text(json.dumps(kept, indent=1) + "\n", encoding="utf-8")
    for name, why in dropped:
        print(f"dropped {name}: {why}", file=sys.stderr)
    print(f"{len(kept)} passed, {len(dropped)} dropped -> {args.out}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build", help="write Harbor item directories")
    b.add_argument("--out", required=True)
    b.add_argument("--instances", nargs="*")
    b.add_argument("--lang", help="comma-separated repo_language filter, e.g. python,go")
    b.add_argument("--limit", type=int)
    b.add_argument("--seed", type=int)
    r = sub.add_parser("record", help="write the gated passed list")
    r.add_argument("--items", required=True)
    r.add_argument("--results", default=str(ROOT / "bench" / "gate" / "results"))
    r.add_argument("--out", required=True)
    args = parser.parse_args()
    {"build": build, "record": record}[args.cmd](args)


if __name__ == "__main__":
    main()
