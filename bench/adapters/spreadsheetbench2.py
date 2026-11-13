#!/usr/bin/env python3
"""SpreadsheetBench 2 -> Terminal-Bench 4.1 style task directories (make_bundle item kind "harbor").

usage:
  spreadsheetbench2.py build  [--category Template] [--ids 01_01,01_02] [--out <dir>] [--data <dir>]
  spreadsheetbench2.py gate   [--ids ...] [--name-prefix sb2] [--jobs <dir>] [--results <file>]
  spreadsheetbench2.py passed [--results <gate.json>] [--out bench/adapters/spreadsheetbench2-passed.json]

`build` writes one task directory per item:

  instruction.md            the dataset instruction plus where the workbook and the output are
  environment/              the item image: python 3.11, openpyxl/pandas/numpy, LibreOffice, /app,
                            and only the input workbook -- never the golden one
  solution/solve.sh         oracle: copy the golden workbook to the output path
  tests/                    the verifier image: LibreOffice + the dataset's own evaluation.py, the input
                            workbook and the golden workbook; test.sh writes /logs/verifier/reward.txt

The verifier recalculates the input, the golden and the agent's output with LibreOffice before comparing,
which is the dataset's documented preprocessing step; `evaluation.compare_workbooks_with_regression` then
returns the dataset's own 0/1.

`gate` builds a one-item bundle with bench/bundle/make_bundle.py and runs it through Harbor twice (oracle,
nop), writing every result to <results> outside the repo. `passed` turns the gate results into the
make_bundle item list; an item enters the list only with oracle 1 and nop 0.

The dataset zip is 134 MB and must stay out of the repo:
  curl -L -o /tmp/sb2.zip https://huggingface.co/datasets/KAKA22/SpreadsheetBench-v2/resolve/main/spreadsheetbench-v2-09-10.zip
  unzip -q /tmp/sb2.zip -d ~/.pivot-dev/bench/data/spreadsheetbench2

Categories: Template (97) is the one gated here. Debugging and Financial_Model generate the same shape and
carry the dataset's own per-item comparison modes (`Color` font check, `Embedded` formula check) from
evaluation.process_single_item; Debugging keeps one golden per folder, shared by the items of that folder.
Visualization is refused: it is scored by a VLM on chart images exported through the Excel/WPS COM interface
on Windows, so no deterministic verifier exists here. Financial_Model 06_01..06_05 ship malformed docProps
XML that openpyxl cannot parse; the verifier's LibreOffice recalc rewrote 06_01 and its golden scored 1, but
the other four were not measured.
"""
import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
BENCH = Path.home() / ".pivot-dev" / "bench"
DATA_HOME = BENCH / "data" / "spreadsheetbench2"
MAKE_BUNDLE = REPO / "bench" / "bundle" / "make_bundle.py"

WORKDIR = "/app"
# SpreadsheetBench 2 sets no agent budget. SkillsBench gives its spreadsheet items 600 to 900 s; this takes the upper end.
BUDGET_SEC = 900.0
CATEGORIES = ("Template", "Debugging", "Financial_Model", "Visualization")

# The dataset's own scorer, taken verbatim from the repository at its last commit (2026-10-21).
EVALUATION_COMMIT = "a7bdc2d358e052d35a94768e1f487c0d9e9c0011"
EVALUATION_URL = f"https://raw.githubusercontent.com/RUCKBReasoning/SpreadsheetBench-2/{EVALUATION_COMMIT}/evaluation/evaluation.py"
EVALUATION_SHA256 = "04a2a75b29805ab40efe93e202384c365d1d32b9c924c1a4aed56e41249facb0"

IMAGE = "python:3.11-slim-bookworm"
LO_INSTALL = ("apt-get update && apt-get install -y --no-install-recommends libreoffice-calc "
              "&& rm -rf /var/lib/apt/lists/*")

ENVIRONMENT_DOCKERFILE = f"""\
FROM {IMAGE}
ENV DEBIAN_FRONTEND=noninteractive
RUN {LO_INSTALL}
RUN pip install --no-cache-dir openpyxl==3.1.5 pandas numpy xlsxwriter
WORKDIR {WORKDIR}
COPY ["{{input_name}}", "{WORKDIR}/{{input_name}}"]
"""

TESTS_DOCKERFILE = f"""\
FROM {IMAGE}
ENV DEBIAN_FRONTEND=noninteractive
RUN {LO_INSTALL}
RUN pip install --no-cache-dir openpyxl==3.1.5 tqdm==4.67.1
WORKDIR {WORKDIR}
COPY . /tests/
"""

SOLVE_SH = """\
#!/bin/bash
# Oracle: the golden workbook is the answer; the output path is the only thing the verifier reads.
set -eu
here="$(cd "$(dirname "${{BASH_SOURCE[0]}}")" && pwd)"
cp "$here/{golden_name}" "{workdir}/{output_name}"
"""

TEST_SH = """\
#!/bin/bash
# Runs the dataset's own comparison in this fresh verifier container. The reward is one number in
# /logs/verifier/reward.txt: 1 only when every cell of the answer range matches the golden workbook.
set -u
mkdir -p /logs/verifier
echo 0 > /logs/verifier/reward.txt
cd {workdir} || exit 0
python3 /tests/verify.py
"""

VERIFY_PY = '''\
#!/usr/bin/env python3
"""Score one SpreadsheetBench 2 item with the dataset's own comparison (evaluation.py, unmodified)."""
import json
import os
import shutil
import subprocess
import sys
import tempfile

TESTS = "/tests"
REWARD_DIR = "/logs/verifier"
sys.path.insert(0, TESTS)
from evaluation import compare_workbooks_with_regression  # noqa: E402  the dataset's own scorer


def write_reward(value: int, message: str) -> None:
    os.makedirs(REWARD_DIR, exist_ok=True)
    with open(os.path.join(REWARD_DIR, "reward.txt"), "w", encoding="utf-8") as fh:
        fh.write(f"{value}\\n")
    print(f"reward={value} {message}")


def recalculated(path: str, work: str) -> str:
    """LibreOffice re-save of `path` with every formula evaluated.

    The dataset's README requires recalculating the input and golden workbooks before testing, and a
    workbook written by openpyxl carries no cached values at all, so the comparison would read None for
    every formula cell.
    """
    src_dir = tempfile.mkdtemp(dir=work)
    dst_dir = tempfile.mkdtemp(dir=work)
    shutil.copy(path, os.path.join(src_dir, "book.xlsx"))
    proc = subprocess.run(
        ["soffice", "--headless", "--norestore", f"-env:UserInstallation=file://{src_dir}/lo",
         "--convert-to", "xlsx", "--outdir", dst_dir, os.path.join(src_dir, "book.xlsx")],
        capture_output=True, text=True, timeout=900,
    )
    out = os.path.join(dst_dir, "book.xlsx")
    if proc.returncode != 0 or not os.path.exists(out):
        raise RuntimeError(f"LibreOffice could not recalculate {path}: {proc.stdout}{proc.stderr}".strip())
    return out


def main() -> None:
    with open(os.path.join(TESTS, "meta.json"), encoding="utf-8") as fh:
        meta = json.load(fh)
    item = meta["id"]
    output = os.path.join(os.getcwd(), meta["output_name"])
    if not os.path.exists(output):
        write_reward(0, f"{item}: output file not exist ({output})")
        return
    work = tempfile.mkdtemp(prefix="sb2-")
    try:
        input_file = recalculated(os.path.join(TESTS, "input", meta["input_name"]), work)
        golden = recalculated(os.path.join(TESTS, "golden", meta["golden_name"]), work)
        produced = recalculated(output, work)
    except Exception as exc:  # a workbook LibreOffice cannot open is a failed output, not a failed verifier
        write_reward(0, f"{item}: recalculation failed: {exc}")
        return
    try:
        _, error, correct, total, reg, mod = compare_workbooks_with_regression(
            input_file, golden, produced, meta["answer_position"],
            with_font_color=meta["with_font_color"], with_formula=meta["with_formula"],
        )
    except Exception as exc:
        write_reward(0, f"{item}: comparison failed: {exc}")
        return
    # evaluation.process_single_item's own rule: 0.998 rounds up to a clean regression pass.
    reg_ratio = round(reg["correct"] / reg["total"], 4) if reg["total"] else 0.0
    mod_ratio = round(mod["correct"] / mod["total"], 4) if mod["total"] else 0.0
    if reg_ratio >= 0.998:
        reg_ratio = 1.0
    passed = reg_ratio == 1.0 and mod_ratio == 1.0
    detail = f"{item}: cells {correct}/{total}, regression {reg_ratio}, modification {mod_ratio}"
    write_reward(1 if passed else 0, detail if passed else f"{detail}, first error: {error}")


if __name__ == "__main__":
    main()
'''


def dataset_root(explicit: str | None, category: str) -> Path:
    root = Path(explicit) if explicit else DATA_HOME / "spreadsheetbench-v2"
    if not (root / category / "dataset.json").exists():
        raise SystemExit(
            f"{root} does not hold the extracted SpreadsheetBench 2 dataset "
            f"({category}/dataset.json missing); pass --data or see the module docstring for the download."
        )
    return root


def evaluation_source(cache: Path) -> str:
    """The dataset's evaluation.py at the pinned commit, verified against its digest."""
    cached = cache / "evaluation.py"
    if cached.exists() and hashlib.sha256(cached.read_bytes()).hexdigest() == EVALUATION_SHA256:
        return cached.read_text(encoding="utf-8")
    with urllib.request.urlopen(EVALUATION_URL, timeout=60) as response:
        text = response.read().decode("utf-8")
    digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    if digest != EVALUATION_SHA256:
        raise SystemExit(f"{EVALUATION_URL} has sha256 {digest}, expected {EVALUATION_SHA256}")
    cache.mkdir(parents=True, exist_ok=True)
    cached.write_text(text, encoding="utf-8")
    return text


def comparison_flags(category: str, item: dict) -> tuple[bool, bool]:
    """evaluation.process_single_item's per-item comparison modes (Debugging variants only)."""
    if "Debugging" not in category:
        return False, False
    path = item.get("spreadsheet_path", "")
    return "Color" in path, "Embedded" in path


def instruction_text(item: dict, input_name: str, output_name: str) -> str:
    return (
        f"{item['instruction'].strip()}\n"
        "\n"
        f"The workbook is `{WORKDIR}/{input_name}`. Write the finished workbook to "
        f"`{WORKDIR}/{output_name}`; that file is the only thing checked.\n"
        "\n"
        "Keep the workbook's sheets, layout and every value the task does not ask you to change. "
        "Python 3 with openpyxl, pandas, numpy and xlsxwriter is installed, and LibreOffice is available "
        "(`soffice --headless --convert-to xlsx --outdir <dir> <file>`).\n"
    )


def write_item(root: Path, out: Path, category: str, item: dict, evaluation: str) -> Path:
    item_id = str(item["id"])
    src_input = root / category / item["spreadsheet_path"]
    src_golden = root / category / item["golden_response_path"]
    input_name, golden_name = src_input.name, src_golden.name
    output_name = f"{item_id}_output.xlsx"
    task = out / f"{category.lower()}-{item_id.replace('_', '-')}"
    if task.exists():
        shutil.rmtree(task)

    env, solution, tests = task / "environment", task / "solution", task / "tests"
    for d in (env, solution, tests, tests / "input", tests / "golden"):
        d.mkdir(parents=True)
    # Only the input workbook reaches the agent: the dataset keeps goldens as siblings of the inputs.
    shutil.copy2(src_input, env / input_name)
    shutil.copy2(src_input, tests / "input" / input_name)
    shutil.copy2(src_golden, tests / "golden" / golden_name)
    # The oracle runs in the item container with its solution dir at /solution: the golden workbook travels there.
    shutil.copy2(src_golden, solution / golden_name)

    (task / "instruction.md").write_text(instruction_text(item, input_name, output_name), encoding="utf-8")
    (task / "task.toml").write_text(f"[agent]\ntimeout_sec = {BUDGET_SEC}\n", encoding="utf-8")
    (env / "Dockerfile").write_text(
        ENVIRONMENT_DOCKERFILE.format(input_name=input_name), encoding="utf-8")
    (solution / "solve.sh").write_text(
        SOLVE_SH.format(golden_name=golden_name, workdir=WORKDIR, output_name=output_name), encoding="utf-8")
    (solution / "solve.sh").chmod(0o755)
    (tests / "Dockerfile").write_text(TESTS_DOCKERFILE, encoding="utf-8")
    (tests / "test.sh").write_text(TEST_SH.format(workdir=WORKDIR), encoding="utf-8")
    (tests / "test.sh").chmod(0o755)
    (tests / "verify.py").write_text(VERIFY_PY, encoding="utf-8")
    (tests / "evaluation.py").write_text(evaluation, encoding="utf-8")
    with_font_color, with_formula = comparison_flags(category, item)
    (tests / "meta.json").write_text(json.dumps({
        "id": item_id,
        "input_name": input_name,
        "golden_name": golden_name,
        "output_name": output_name,
        "answer_position": item["answer_position"],
        "with_font_color": with_font_color,
        "with_formula": with_formula,
    }, indent=1) + "\n", encoding="utf-8")
    return task


def build(args: argparse.Namespace) -> list[dict]:
    root = dataset_root(args.data, args.category)
    category = args.category
    if category == "Visualization":
        raise SystemExit(
            "Visualization items are scored by a VLM on chart images exported through the Excel/WPS COM "
            "interface on Windows: there is no deterministic verifier to run here."
        )
    items = json.loads((root / category / "dataset.json").read_text(encoding="utf-8"))
    if args.ids:
        wanted = {i.strip() for i in args.ids.split(",") if i.strip()}
        known = {str(item["id"]) for item in items}
        missing = wanted - known
        if missing:
            raise SystemExit(f"{category} has no items {sorted(missing)}")
        items = [item for item in items if str(item["id"]) in wanted]
    out = Path(args.out) if args.out else DATA_HOME / "tasks" / category.lower()
    out.mkdir(parents=True, exist_ok=True)
    evaluation = evaluation_source(DATA_HOME)
    tasks = []
    for item in items:
        task = write_item(root, out, category, item, evaluation)
        tasks.append({"name": task.name, "kind": "harbor", "src": str(task), "workdir": WORKDIR})
        print(task)
    if getattr(args, "write_list", True):
        (out / "items.json").write_text(json.dumps(tasks, indent=1) + "\n", encoding="utf-8")
        print(f"{len(tasks)} {category} items under {out}; item list {out / 'items.json'}")
    else:
        print(f"{len(tasks)} {category} items under {out}")
    return tasks


def harbor_run(bundle: Path, agent: str, jobs: Path, name: str, log_dir: Path) -> dict:
    job = jobs / f"{name}__{agent}"
    if job.exists():
        shutil.rmtree(job)
    jobs.mkdir(parents=True, exist_ok=True)
    log_dir.mkdir(parents=True, exist_ok=True)
    log = log_dir / f"{name}__{agent}.log"
    cmd = ["harbor", "run", "-p", str(bundle), "-a", agent, "-o", str(jobs), "-n", "1",
           "--job-name", job.name, "-y"]
    started = time.time()
    with log.open("w", encoding="utf-8") as fh:
        fh.write(" ".join(cmd) + "\n")
        fh.flush()
        rc = subprocess.run(cmd, stdout=fh, stderr=subprocess.STDOUT).returncode
    rewards, errors = {}, []
    for trial in sorted(p for p in job.iterdir() if p.is_dir() and (p / "verifier").is_dir()):
        reward = trial / "verifier" / "reward.json"
        if reward.exists():
            try:
                rewards = json.loads(reward.read_text(encoding="utf-8"))
            except json.JSONDecodeError:
                errors.append("reward.json unparsable")
        verifier_errors = trial / "verifier" / "verifier-errors.txt"
        if verifier_errors.exists():
            errors += [ln.strip() for ln in verifier_errors.read_text(encoding="utf-8").splitlines() if ln.strip()]
    return {"agent": agent, "rc": rc, "seconds": round(time.time() - started, 1), "job": str(job),
            "log": str(log), "reward": rewards, "verifier_errors": errors}


def gate(args: argparse.Namespace) -> dict:
    args.write_list = False  # the full category list stays as `build` wrote it
    tasks = build(args)
    jobs = Path(args.jobs) if args.jobs else BENCH / "gate-jobs"
    bundles = DATA_HOME / "bundles"
    bundles.mkdir(parents=True, exist_ok=True)
    results_path = Path(args.results) if args.results else DATA_HOME / "gate.json"
    results = json.loads(results_path.read_text(encoding="utf-8")) if results_path.exists() else {}
    for task in tasks:
        name = f"{args.name_prefix}-{task['name']}"
        bundle = bundles / name
        spec = bundles / f"{name}.spec.json"
        spec.write_text(json.dumps({"name": name, "items": [{**task, "name": "item-1"}]}, indent=1) + "\n",
                        encoding="utf-8")
        subprocess.run([sys.executable, str(MAKE_BUNDLE), str(spec), str(bundle)], check=True)
        entry = {"item": task, "bundle": str(bundle)}
        for agent in ("oracle", "nop"):
            run = harbor_run(bundle, agent, jobs, name, DATA_HOME / "gate-logs")
            entry[agent] = run["reward"].get("item-1") if isinstance(run["reward"], dict) else None
            entry[f"{agent}_detail"] = run
            print(f"{name} {agent} reward={entry[agent]} {run['seconds']}s rc={run['rc']} "
                  f"errors={run['verifier_errors']}", flush=True)
        results[task["name"]] = entry
        results_path.write_text(json.dumps(results, indent=1) + "\n", encoding="utf-8")
    return results


def passed(args: argparse.Namespace) -> list[dict]:
    results_path = Path(args.results) if args.results else DATA_HOME / "gate.json"
    results = json.loads(results_path.read_text(encoding="utf-8"))
    items = [entry["item"] for entry in results.values() if entry.get("oracle") == 1 and entry.get("nop") == 0]
    dropped = {name: {"oracle": entry.get("oracle"), "nop": entry.get("nop")}
               for name, entry in results.items() if name not in {i["name"] for i in items}}
    if args.out:
        out = Path(args.out)
        out.write_text(json.dumps(items, indent=1) + "\n", encoding="utf-8")
        print(f"{len(items)} gated items -> {out}")
    print(json.dumps({"passed": [i["name"] for i in items], "dropped": dropped}, indent=1))
    return items


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="command", required=True)

    def common(p: argparse.ArgumentParser) -> None:
        p.add_argument("--category", default="Template", choices=CATEGORIES)
        p.add_argument("--ids", help="comma-separated item ids; default every item of the category")
        p.add_argument("--data", help="extracted dataset root (holds Template/, Debugging/, ...)")
        p.add_argument("--out", help="task directory root")

    build_p = sub.add_parser("build", help="write one task directory per item")
    common(build_p)

    gate_p = sub.add_parser("gate", help="one-item bundle, oracle and nop through Harbor, per item")
    common(gate_p)
    gate_p.add_argument("--name-prefix", default="sb2")
    gate_p.add_argument("--jobs", help="Harbor job directory (default ~/.pivot-dev/bench/gate-jobs)")
    gate_p.add_argument("--results", help="gate results JSON (default ~/.pivot-dev/bench/data/spreadsheetbench2/gate.json)")

    passed_p = sub.add_parser("passed", help="write the make_bundle item list from gate results")
    passed_p.add_argument("--results")
    passed_p.add_argument("--out", default=str(HERE / "spreadsheetbench2-passed.json"))

    args = ap.parse_args()
    if args.command == "build":
        build(args)
    elif args.command == "gate":
        gate(args)
    else:
        passed(args)


if __name__ == "__main__":
    main()
