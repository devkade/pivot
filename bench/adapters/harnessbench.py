#!/usr/bin/env python3
"""Harness-Bench -> Terminal-Bench 4.1 style Harbor items for bench/bundle/make_bundle.py.

Each selected task becomes one `kind: "harbor"` item, the layout make_bundle.py consumes unchanged:

  instruction.md            the task's instruction.md, with $WORKSPACE replaced by the item workdir
  environment/Dockerfile    python 3.12 on Debian bookworm, the task's workspace at /workspace, the hook's setup run
  environment/workspace/    the task's seed workspace
  solution/solve.sh         copies tests/reference (minus setup_reference.py), then runs apply_reference when present
  solution/reference/       the task's reference artefacts
  solution/setup_reference.py  the task's own apply_reference, when it has one
  tests/Dockerfile          the same base, the hidden task package at /hidden, the grader at /opt/harnessbench
  tests/test.sh             scores the agent's /workspace read-only as uid 1000 and writes reward.json
  tests/hidden/tests/       the task's tests (cases, outcome test, ground truth, reference)
  tests/hidden/workspace/   the task's seed, which source checks compare against
  tests/hidden/cases.json   cases.yaml as JSON, which grade_entrypoint.py reads from the environment
  tests/_grader/            harnessbench.grading and grade_entrypoint.py from the dataset checkout

The grader is the dataset's own `docker/grader/grade_entrypoint.py` with `src/harnessbench/grading`; the semantic
judge is not run (the bench has no model call inside a verifier), so a task whose core block needs it fails the gate.
The setup hook runs during the image build, where the container paths match the ones a run uses; a hook that needs a
nested Docker daemon or a per-run inode cannot be converted and the item fails its gate.

The selection in `harnessbench-selected.json` is the dataset list: 40 tasks chosen from the 274 for domain coverage,
bounded timeouts, non-template task shapes, no nested-Docker hooks, and a mix with and without public tests, so the
test gate's effect can be read from the result.

usage:
  harnessbench.py build --source DIR --out DIR [--ids A,B,...]
  harnessbench.py record --items DIR/items.json --results bench/gate/results --out PASSED.json
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

try:
    import yaml
except ModuleNotFoundError:  # the bench host has no Python packages; uv runs this adapter with PyYAML only
    if os.environ.get("HARNESSBENCH_ADAPTER_BOOTSTRAPPED") or not shutil.which("uv"):
        raise
    os.environ["HARNESSBENCH_ADAPTER_BOOTSTRAPPED"] = "1"
    raise SystemExit(subprocess.run(["uv", "run", "--with", "pyyaml==6.0.2", "python3", *sys.argv]).returncode)

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "bench"))
from bench_home import BENCH_HOME, relative  # noqa: E402

SELECTED = ROOT / "bench" / "adapters" / "harnessbench-selected.json"
BASE = "python:3.12-slim-bookworm"
# The grader refuses to run unless host `git --version` is exactly the dataset's pinned one (bookworm's).
GRADER_TOOLS = "git sqlite3 ca-certificates"
PIP = "pyyaml==6.0.2"

PREPARE = """\
import importlib.util
import json
import os
import subprocess
from pathlib import Path

Path("/workspace").mkdir(parents=True, exist_ok=True)
Path("/runtime").mkdir(parents=True, exist_ok=True)

spec = importlib.util.spec_from_file_location("hooks", "/opt/bench/hooks.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

def helper(command, *, workspace_read_only=False, runtime_read_only=False, workdir="/runtime"):
    completed = subprocess.run(
        [str(part) for part in command],
        cwd=workdir,
        env={**os.environ, "HB_WORKSPACE": "/workspace", "HB_RUNTIME": "/runtime"},
        text=True,
        capture_output=True,
    )
    if completed.returncode != 0:
        raise SystemExit(completed.stderr.strip() or completed.stdout.strip())
    return completed

prepare = getattr(module, "prepare_runtime", None)
state = prepare({
    "workspace": "/workspace",
    "sandbox": "/runtime",
    "service_bind_host": "127.0.0.1",
    "service_public_host": "127.0.0.1",
    "run_trusted_helper": helper,
}) if callable(prepare) else {}
serializable = {key: value for key, value in dict(state or {}).items() if not key.startswith("_") and isinstance(value, (str, int, float, bool, list, dict))}
Path("/opt/bench/runtime_state.json").write_text(json.dumps(serializable, indent=1) + "\\n", encoding="utf-8")
"""

APPLY_REFERENCE = """\
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

spec = importlib.util.spec_from_file_location("setup_reference", sys.argv[1])
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

def helper(command, *, workspace_read_only=False, runtime_read_only=False, workdir="/runtime"):
    completed = subprocess.run(
        [str(part) for part in command],
        cwd=workdir,
        env={**os.environ, "HB_WORKSPACE": "/workspace", "HB_RUNTIME": "/runtime"},
        text=True,
        capture_output=True,
    )
    if completed.returncode != 0:
        raise SystemExit(completed.stderr.strip() or completed.stdout.strip())
    return completed

state = {}
json_path = Path("/opt/bench/runtime_state.json")
if json_path.is_file():
    state = json.loads(json_path.read_text(encoding="utf-8"))
state["_RUN_TRUSTED_HELPER"] = helper
module.apply_reference(Path("/workspace"), Path("/runtime"), state)
"""

ENTRYPOINT = """\
#!/bin/bash
set -euo pipefail
python3 -B /opt/bench/prepare.py
rm -f /opt/bench/hooks.py /opt/bench/prepare.py
exec "$@"
"""

SOLVE = """\
#!/bin/bash
set -euo pipefail
if [ -d /solution/reference ]; then
  cp -a /solution/reference/. /workspace/
fi
rm -f /workspace/setup_reference.py
if [ -f /solution/setup_reference.py ]; then
  python3 -B /opt/bench/apply_reference.py /solution/setup_reference.py
fi
"""

TEST = """\
#!/bin/bash
set -uo pipefail
mkdir -p /logs/verifier
export PYTHONPATH=/opt/harnessbench
export PYTHONDONTWRITEBYTECODE=1
export HARNESSBENCH_TASK_ID={task_id}
export HARNESSBENCH_REQUIRED_ARTIFACTS='{artifacts}'
export HARNESSBENCH_OUTCOME_TEST=tests/test_outcome.py
export HARNESSBENCH_CASES_JSON="$(cat /hidden/cases.json)"
id grader >/dev/null 2>&1 || useradd -u 1000 -m grader
chmod -R a+rX /hidden /workspace 2>/dev/null || true
chmod -R a-w /workspace 2>/dev/null || true
set +e
setpriv --reuid=1000 --regid=1000 --clear-groups python3 /opt/harnessbench/grade_entrypoint.py \\
  > /logs/verifier/grader.json 2> /logs/verifier/grader.err
set -e
python3 - <<'PY'
import json
from pathlib import Path

root = Path("/logs/verifier")
try:
    result = json.loads((root / "grader.json").read_text(encoding="utf-8"))
    # The bench rewards a perfect outcome only: every case, every gate, full weight.
    success = float(result.get("outcome_score") or 0) >= 1.0 - 1e-9
except (OSError, json.JSONDecodeError, TypeError, ValueError):
    result, success = {}, False
(root / "reward.txt").write_text(("1" if success else "0") + "\\n", encoding="utf-8")
(root / "score.json").write_text(json.dumps(result, indent=1) + "\\n", encoding="utf-8")
PY
"""

DOCKERFILE_ENV = """\
FROM {base}
RUN apt-get update \\
 && apt-get install -y --no-install-recommends {tools} \\
 && rm -rf /var/lib/apt/lists/*
{extra}WORKDIR {workdir}
COPY workspace/ {workdir}/
{prepare}"""

DOCKERFILE_TESTS = """\
FROM {base}
RUN apt-get update \\
 && apt-get install -y --no-install-recommends {tools} util-linux \\
 && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir {pip}
COPY _grader/ /opt/harnessbench/
COPY hidden/ /hidden/
COPY test.sh /tests/test.sh
ENV PYTHONPATH=/opt/harnessbench
WORKDIR /tests
"""

# required_tools entries that are Python distributions, mapped to the pip spec the task declares.
PIP_TOOLS = {
    "lxml": "lxml",
    "python-docx": "python-docx",
    "python-slugify": "python-slugify",
    "PyYAML": "pyyaml",
    "pytest": "pytest",
}


def task_meta(task_dir: Path) -> dict:
    return yaml.safe_load((task_dir / "task.yaml").read_text(encoding="utf-8"))


def extra_pip(meta: dict) -> list[str]:
    tools = (meta.get("environment") or {}).get("required_tools") or {}
    return [f"{name}=={tools[name]}" if str(tools[name])[0].isdigit() else PIP_TOOLS[name] for name in tools if name in PIP_TOOLS]


def copy_tree(source: Path, target: Path) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    # A task whose seed is empty omits workspace/; the hook or the agent creates it.
    if source.is_dir():
        shutil.copytree(source, target)
    else:
        target.mkdir(parents=True)


def build_item(task_id: str, source: Path, out: Path, grader_source: Path) -> dict:
    task_dir = source / "tasks" / task_id
    if not task_dir.is_dir():
        raise SystemExit(f"no such task: {task_dir}")
    meta = task_meta(task_dir)
    workdir = "/workspace"
    item = out / task_id
    if item.exists():
        shutil.rmtree(item)
    (item / "environment").mkdir(parents=True)
    (item / "solution").mkdir()
    (item / "tests").mkdir()

    instruction = (task_dir / "instruction.md").read_text(encoding="utf-8")
    if "$WORKSPACE" in instruction:
        instruction = instruction.replace("$WORKSPACE", workdir)
    (item / "instruction.md").write_text(instruction.rstrip() + "\n", encoding="utf-8")

    copy_tree(task_dir / "workspace", item / "environment" / "workspace")
    hooks = task_dir / str(meta.get("hooks_module") or "").strip() if meta.get("hooks_module") else None
    prepare = ""
    if hooks and hooks.is_file():
        shutil.copy2(hooks, item / "environment" / "hooks.py")
        (item / "environment" / "prepare.py").write_text(PREPARE, encoding="utf-8")
        prepare = (
            "COPY hooks.py prepare.py /opt/bench/\n"
            "RUN python3 -B /opt/bench/prepare.py && rm -rf /opt/bench/hooks.py /opt/bench/prepare.py\n"
        )
    extra = "".join(f"RUN pip install --no-cache-dir {spec}\n" for spec in extra_pip(meta))
    (item / "environment" / "Dockerfile").write_text(
        DOCKERFILE_ENV.format(base=BASE, tools=GRADER_TOOLS, extra=extra, workdir=workdir, prepare=prepare),
        encoding="utf-8",
    )

    reference = task_dir / "tests" / "reference"
    copy_tree(reference, item / "solution" / "reference")
    setup = reference / "setup_reference.py"
    if setup.is_file():
        (item / "solution" / "reference" / "setup_reference.py").unlink()
        shutil.copy2(setup, item / "solution" / "setup_reference.py")
        (item / "solution" / "apply_reference.py").write_text(APPLY_REFERENCE, encoding="utf-8")
    (item / "solution" / "solve.sh").write_text(SOLVE, encoding="utf-8")

    tests = item / "tests"
    copy_tree(task_dir / "tests", tests / "hidden" / "tests")
    copy_tree(task_dir / "workspace", tests / "hidden" / "workspace")
    for leftover in ("setup_reference.py",):
        (tests / "hidden" / "tests" / leftover).unlink(missing_ok=True)
    cases = yaml.safe_load((task_dir / "tests" / "cases.yaml").read_text(encoding="utf-8"))
    (tests / "hidden" / "cases.json").write_text(
        json.dumps(cases, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8"
    )
    copy_tree(grader_source / "src" / "harnessbench", tests / "_grader" / "harnessbench")
    shutil.copy2(grader_source / "docker" / "grader" / "grade_entrypoint.py", tests / "_grader" / "grade_entrypoint.py")
    (tests / "Dockerfile").write_text(
        DOCKERFILE_TESTS.format(base=BASE, tools=GRADER_TOOLS, pip=PIP), encoding="utf-8"
    )
    artifacts = json.dumps(meta.get("required_artifacts") or [])
    (tests / "test.sh").write_text(
        TEST.replace("{task_id}", task_id).replace("{artifacts}", artifacts), encoding="utf-8"
    )

    extra_dirs = ["/runtime"] if hooks and hooks.is_file() else []
    return {
        "name": f"hb-{task_id}",
        "kind": "harbor",
        "src": relative(item),
        "workdir": workdir,
        **({"extra_dirs": extra_dirs} if extra_dirs else {}),
    }


def build(source: Path, out: Path, ids: list[str]) -> None:
    selected = json.loads(SELECTED.read_text(encoding="utf-8"))
    known = [entry["id"] for entry in selected["items"]]
    missing = [task_id for task_id in ids if not (source / "tasks" / task_id).is_dir()]
    if missing:
        raise SystemExit(f"no such task in {source / 'tasks'}: {missing}")
    out.mkdir(parents=True, exist_ok=True)
    items = [build_item(task_id, source, out, source) for task_id in (ids or known)]
    (out / "items.json").write_text(json.dumps(items, indent=1) + "\n", encoding="utf-8")
    (out / "spec.json").write_text(
        json.dumps({"name": "harnessbench", "items": items}, indent=1) + "\n", encoding="utf-8"
    )
    print(f"{len(items)} items in {out}")


def record(items_path: Path, results: Path, out: Path) -> None:
    items = json.loads(items_path.read_text(encoding="utf-8"))
    passed = []
    for item in items:
        result = results / f"{item['name']}.json"
        if not result.is_file():
            continue
        value = json.loads(result.read_text(encoding="utf-8"))
        if value.get("oracle") == 1 and value.get("nop") == 0:
            passed.append(item)
    out.write_text(json.dumps(passed, indent=1) + "\n", encoding="utf-8")
    print(f"{len(passed)}/{len(items)} gated into {out}")


def main() -> None:
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="command", required=True)
    b = sub.add_parser("build")
    b.add_argument("--source", type=Path, default=BENCH_HOME / "data" / "harness-bench")
    b.add_argument("--out", type=Path, default=BENCH_HOME / "data" / "harness-bench" / "items")
    b.add_argument("--ids", default="", help="comma-separated task ids; default is the whole selection")
    r = sub.add_parser("record")
    r.add_argument("--items", type=Path, required=True)
    r.add_argument("--results", type=Path, default=ROOT / "bench" / "gate" / "results")
    r.add_argument("--out", type=Path, default=ROOT / "bench" / "adapters" / "harnessbench-passed.json")
    args = ap.parse_args()
    if args.command == "build":
        ids = [value for value in args.ids.split(",") if value]
        build(args.source.resolve(), args.out.resolve(), ids)
    else:
        record(args.items, args.results, args.out)


if __name__ == "__main__":
    main()
