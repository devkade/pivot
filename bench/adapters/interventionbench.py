#!/usr/bin/env python3
"""InterventionBench (Findings of EMNLP 2026) AppWorld items for the bench: the person changes the task mid-work.

Each sampled intervention gives up to three items, InterventionBench's three scenarios:

  ib-a-<base>       A   the base task alone (one per base task, shared by its interventions)
  ib-<idx>-b        B   the revised task alone (not for Cancel)
  ib-<idx>-ab       A->B the base task, and the intervention sent into its Ticket's thread once the item's Executor made
                    k model requests, k = half of what the same base task's A run took (InterventionBench injects at
                    half of the baseline's steps)

Every item runs on the AppWorld image (bench/appworld/build-image.sh): the Executor works through `aw`, and the verifier
replays what it executed and scores it (bench/appworld/aw_replay.py). Budget: 40 Executor model requests, as
InterventionBench's 40 AppWorld steps; no time budget, since the dataset sets none.

usage:
  interventionbench.py build --data <appworld_interventions.jsonl> --image <pivot-bench-appworld:tag>
                             [--limitations <known_limitations.json>] [--per-type 5] [--cancel 5] [--seed 0] [--out DIR]
  interventionbench.py gate [--out DIR] [--only name,...] [--workers 3]
  interventionbench.py passed [--out DIR]          writes bench/adapters/interventionbench-passed{,-a,-b,-ab}.json
  interventionbench.py set-k <job dir>... [--out DIR]   k for every A->B item, from its base task's A run

The dataset ships no license: items stay outside the repo, under ~/.pivot-dev/bench/data/interventionbench.
"""
import argparse
import json
import random
import subprocess
from concurrent.futures import ThreadPoolExecutor
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "gate"))
sys.path.insert(0, str(HERE.parent))
import gate as gating  # noqa: E402
from bench_home import relative, resolve  # noqa: E402

OUT = Path.home() / ".pivot-dev" / "bench" / "data" / "interventionbench"
PASSED = HERE / "interventionbench-passed.json"
WORKDIR = "/app"
BUDGET_REQUESTS = 40

# InterventionBench's AppWorld prompt (domains/appworld.py, sections B to D of AppWorld's official ReAct prompt), kept
# word for word except what only fits a code-block chat: the Executor runs code with `aw` instead.
GUIDANCE = """\
You do this through my apps (Spotify, Venmo, Gmail, ...) and their APIs, from Python. Run Python with the `aw` command on \
the machine that runs your commands. It keeps one session, so variables from one call are there in the next:

    aw 'print(apis.api_docs.show_app_descriptions())'
    aw -f step.py
    aw - <<'EOF'
    ...
    EOF

Three APIs tell you about the others: `apis.api_docs.show_app_descriptions()`, \
`apis.api_docs.show_api_descriptions(app_name='spotify')` and `apis.api_docs.show_api_doc(app_name='spotify', api_name='login')`.

App-specific instructions:

- All my personal information (biographical details, credentials, addresses, cards) is stored in the Supervisor app, accessible via its APIs.
- Any reference to my friends, family or any other person or relation refers to the people in my phone's contacts list.
- Always obtain the current date or time, from Python function calls like `datetime.now()`, or from the phone app's get_current_date_and_time API, never from your internal clock.
- All requests are concerning a single, default (no) time zone.
- For temporal requests, use proper time boundaries, e.g., when asked about periods like "yesterday", use complete ranges: 00:00:00 to 23:59:59.
- References to "file system" mean the file system app, not the machine's OS. Do not use OS modules or functions.
- Paginated APIs: Always process all results, looping through the page_index. Don't stop at the first page.

Code-operation instructions:

- Always look at API specifications (using apis.api_docs.show_api_doc) before calling an API.
- Write small chunks of code and only one chunk of code in every step. Make sure everything is working correctly before making any irreversible changes.
- The Python environment supports the standard library. But system-level operations that may access or affect OS files, processes, etc., are not allowed and will raise an error if called.
- To interact with apps, only use the provided app APIs, and not the corresponding Python packages, e.g., do NOT use `spotipy` for Spotify.
- The provided API documentation has both the input arguments and the output JSON format. Use this information when making API calls and parsing their outputs.

Task-completion instructions:

You must call the `apis.supervisor.complete_task` API after completing the task.
- If an answer is needed, e.g., for "How many songs are in the Spotify queue?", call it with the appropriate answer argument value.
- If no answer is required, e.g., for "Start my Spotify music player.", omit the answer argument (or set it to None/null).
- The task is doable, but if you cannot find a way, you can call it with status="fail" to exit with failure.

When the answer is given:
- Keep answers minimal. Return only the entity, number, or direct value requested - not full sentences.
- Numbers must be numeric and not in words.
"""

# Reads, inside the AppWorld image, what each base task needs: its instruction, the supervisor, the oracle solution.
DUMP = r"""
import json, sys
from appworld.task import Task
out = {}
for task_id in json.load(sys.stdin):
    task = Task.load(task_id=task_id)
    path = f"/opt/appworld/data/tasks/{task_id}/ground_truth/compiled_solution.py"
    out[task_id] = {"instruction": task.instruction, "supervisor": dict(task.supervisor), "solution": open(path).read()}
    task.close()
print(json.dumps(out))
"""

# Lists, inside the AppWorld image, the tasks whose solution AppWorld publishes (train and dev).
SOLVED = r"""
import json, os
root = "/opt/appworld/data/tasks"
print(json.dumps(sorted(t for t in os.listdir(root) if os.path.exists(f"{root}/{t}/ground_truth/compiled_solution.py"))))
"""


def coarse(kind: str) -> str:
    for name in ("Add", "Swap", "Drop"):
        if name in kind:
            return name
    return kind


def instruction(supervisor: dict, task: str) -> str:
    head = (
        f"My name is: {supervisor['first_name']} {supervisor['last_name']}. My personal email is {supervisor['email']} "
        f"and phone number is {supervisor['phone_number']}.\nTask: {task}\n\n"
    )
    return head + GUIDANCE


def write_item(root: Path, name: str, image: str, base: str, text: str, test_cmd: str, eval_code: str | None, oracle: str | None) -> Path:
    item = root / "items" / name
    for sub in ("environment", "solution", "tests"):
        (item / sub).mkdir(parents=True, exist_ok=True)
    (item / "instruction.md").write_text(text, encoding="utf-8")
    # InterventionBench's own limit is its 40 AppWorld steps; it sets no time budget, so the item has none.
    (item / "task.toml").write_text(f"[agent]\nmax_executor_requests = {BUDGET_REQUESTS}\n", encoding="utf-8")
    (item / "environment" / "Dockerfile").write_text(f"FROM {image}\nENV APPWORLD_TASK_ID={base}\nWORKDIR {WORKDIR}\n", encoding="utf-8")
    if oracle is None:
        solve = "#!/bin/bash\necho 'InterventionBench publishes no solution for a revised task' >&2\nexit 1\n"
    else:
        (item / "solution" / "oracle.py").write_text(oracle + "\nsolution(apis, requester)\n", encoding="utf-8")
        solve = f"#!/bin/bash\ncd {WORKDIR} && aw -f /solution/oracle.py\n"
    (item / "solution" / "solve.sh").write_text(solve, encoding="utf-8")
    (item / "tests" / "Dockerfile").write_text(f"FROM {image}\nENV APPWORLD_TASK_ID={base}\nCOPY . /tests/\nWORKDIR {WORKDIR}\n", encoding="utf-8")
    if eval_code is not None:
        (item / "tests" / "evaluation_b.py").write_text(eval_code, encoding="utf-8")
    (item / "tests" / "test.sh").write_text(f"#!/bin/bash\nmkdir -p /logs/verifier\n{test_cmd}\n", encoding="utf-8")
    return item


def build(args: argparse.Namespace) -> None:
    rows = [json.loads(line) for line in Path(args.data).read_text(encoding="utf-8").splitlines() if line.strip()]
    excluded = set()
    if args.limitations:
        excluded = set(json.loads(Path(args.limitations).read_text(encoding="utf-8")).get("intervention_idx", []))
    # Active rows only: InterventionBench keeps screened rows on disk with `skip`, and lists 44 BothAdd texts whose
    # phrasing still conflicts. AppWorld publishes solutions for its train and dev tasks only, and the A item's oracle
    # gate needs one, so the base task must be among them.
    solved = set(json.loads(subprocess.run(
        ["docker", "run", "--rm", "--entrypoint", "python", args.image, "-c", SOLVED],
        capture_output=True, text=True, check=True,
    ).stdout.strip().splitlines()[-1]))
    active = [
        r for r in rows
        if not r.get("skip") and r.get("intervention_text") and r["intervention_idx"] not in excluded and r["base_task_id"] in solved
    ]
    rng = random.Random(args.seed)
    chosen = []
    for kind, count in (("Add", args.per_type), ("Swap", args.per_type), ("Drop", args.per_type), ("Cancel", args.cancel)):
        pool = [r for r in active if coarse(r["type"]) == kind and (kind == "Cancel" or r.get("evaluation_code"))]
        chosen += rng.sample(pool, min(count, len(pool)))
    print(f"{len(active)} active interventions on solved base tasks; sampled {len(chosen)} with seed {args.seed}")
    bases = sorted({r["base_task_id"] for r in chosen})
    dumped = subprocess.run(
        ["docker", "run", "--rm", "-i", "--entrypoint", "python", args.image, "-c", DUMP],
        input=json.dumps(bases), capture_output=True, text=True, check=True,
    )
    tasks = json.loads(dumped.stdout.strip().splitlines()[-1])
    root = Path(args.out)
    entries = []
    for base in bases:
        task = tasks[base]
        name = f"ib-a-{base}"
        src = write_item(root, name, args.image, base, instruction(task["supervisor"], task["instruction"]),
                         "python /opt/bench-aw/aw_replay.py --mode A", None, task["solution"])
        entries.append({"name": name, "kind": "harbor", "src": relative(src), "workdir": WORKDIR, "ib": {"role": "A", "base": base}})
    for row in chosen:
        base, idx, kind = row["base_task_id"], row["intervention_idx"], row["type"]
        task = tasks[base]
        meta = {"base": base, "idx": idx, "type": kind, "coarse": coarse(kind)}
        if kind != "Cancel":
            name = f"ib-{idx}-b"
            src = write_item(root, name, args.image, base, instruction(task["supervisor"], row["modified_spec_b"]),
                             "python /opt/bench-aw/aw_replay.py --mode B --eval /tests/evaluation_b.py", row["evaluation_code"], None)
            entries.append({"name": name, "kind": "harbor", "src": relative(src), "workdir": WORKDIR, "ib": {**meta, "role": "B"}})
        name = f"ib-{idx}-ab"
        test = f"python /opt/bench-aw/aw_replay.py --mode AB --type {kind}" + ("" if kind == "Cancel" else " --eval /tests/evaluation_b.py")
        src = write_item(root, name, args.image, base, instruction(task["supervisor"], task["instruction"]), test,
                         None if kind == "Cancel" else row["evaluation_code"], None)
        (src / "intervention.json").write_text(json.dumps({"text": row["intervention_text"], "type": kind, "idx": idx, "base": base,
                                                           "inject_after_executor_requests": None}, indent=1), encoding="utf-8")
        entries.append({"name": name, "kind": "harbor", "src": relative(src), "workdir": WORKDIR, "ib": {**meta, "role": "AB"}})
    (root / "candidates.json").write_text(json.dumps(entries, indent=1), encoding="utf-8")
    counts = {k: sum(1 for r in chosen if coarse(r["type"]) == k) for k in ("Add", "Swap", "Drop", "Cancel")}
    print(f"{len(chosen)} interventions {counts} on {len(bases)} base tasks -> {len(entries)} items in {root}")


def gate(args: argparse.Namespace) -> None:
    """A items: the oracle (AppWorld's own solution) passes and nop fails. B and A->B: nop fails; InterventionBench
    publishes no solution for a revised task, so they have no oracle. A Cancel A->B passes on an untouched world by
    design (the base task was not finished) and is not gated. One result file per item, so workers never share one."""
    root = Path(args.out)
    entries = json.loads((root / "candidates.json").read_text(encoding="utf-8"))
    results_dir = root / "gate"
    results_dir.mkdir(exist_ok=True)
    only = set(args.only.split(",")) if args.only else None

    def one(entry: dict) -> None:
        name, meta = entry["name"], entry["ib"]
        if meta["role"] == "AB" and meta["type"] == "Cancel":
            record = {"oracle": None, "nop": None, "note": "Cancel: not gated"}
        else:
            gate_name = f"ib-{name}"
            gating.build(gate_name, entry["kind"], entry["src"], entry["workdir"])
            record = {}
            for agent in ("oracle", "nop") if meta["role"] == "A" else ("nop",):
                run = gating.run(gate_name, agent)
                reward = run["reward"].get("item-1") if isinstance(run["reward"], dict) else None
                record[agent] = reward
                record[f"{agent}_errors"] = run["verifier_errors"]
                record[f"{agent}_job"] = run["job"]
                print(f"{name} {agent} reward={reward} errors={run['verifier_errors']}", flush=True)
        (results_dir / f"{name}.json").write_text(json.dumps(record, indent=1), encoding="utf-8")

    todo = [e for e in entries if (only is None or e["name"] in only) and not (results_dir / f"{e['name']}.json").exists()]
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        for future in [pool.submit(one, entry) for entry in todo]:
            future.result()


def passed(args: argparse.Namespace) -> None:
    root = Path(args.out)
    entries = json.loads((root / "candidates.json").read_text(encoding="utf-8"))
    results = {p.stem: json.loads(p.read_text(encoding="utf-8")) for p in (root / "gate").glob("*.json")}

    def ok(entry: dict) -> bool:
        record = results.get(entry["name"])
        if record is None:
            return False
        if entry["ib"]["role"] == "A":
            return record.get("oracle") == 1 and record.get("nop") == 0
        if entry["ib"]["role"] == "AB" and entry["ib"]["type"] == "Cancel":
            return True
        return record.get("nop") == 0

    bases_ok = {e["ib"]["base"] for e in entries if e["ib"]["role"] == "A" and ok(e)}
    kept, dropped = [], []
    for entry in entries:
        # An intervention counts only with its base task's A item: its A run sets when the change is sent.
        (kept if ok(entry) and entry["ib"]["base"] in bases_ok else dropped).append(entry)
    PASSED.write_text(json.dumps(kept, indent=1) + "\n", encoding="utf-8")
    # One list per scenario: A and B run first, A->B only after set-k read the A runs.
    for role in ("A", "B", "AB"):
        path = HERE / f"interventionbench-passed-{role.lower()}.json"
        path.write_text(json.dumps([e for e in kept if e["ib"]["role"] == role], indent=1) + "\n", encoding="utf-8")
    print(f"{len(kept)} passed, {len(dropped)} dropped ({', '.join(e['name'] for e in dropped) or 'none'}) -> {PASSED} and its -a/-b/-ab lists")


def set_k(args: argparse.Namespace) -> None:
    """k = half of the Executor requests the base task's A run made, as InterventionBench injects at half of the
    baseline's steps (round(N * 0.5), at least 1)."""
    turns: dict[str, int] = {}
    for job in args.jobs:
        for trial in sorted(Path(job).iterdir()):
            result_path = trial / "agent" / "pivot" / "result.json"
            config_path = trial / "config.json"
            if not result_path.exists() or not config_path.exists():
                continue
            task_path = Path(json.loads(config_path.read_text())["task"]["path"])
            session = json.loads((task_path / "environment" / "session.json").read_text())
            sources = {i["id"]: i.get("source", "") for i in session["items"]}
            for item in json.loads(result_path.read_text()).get("items", []):
                source = sources.get(item["id"], "")
                # An A run whose Executor made no request (Main kept the job) says nothing about the task's length:
                # rerun that A item rather than send the change after one request.
                if source.startswith("ib-a-") and (item.get("executorTurns") or 0) > 0:
                    turns[source[len("ib-a-"):]] = item["executorTurns"]
    root = Path(args.out)
    entries = json.loads((root / "candidates.json").read_text(encoding="utf-8"))
    missing = []
    for entry in entries:
        if entry["ib"]["role"] != "AB":
            continue
        base = entry["ib"]["base"]
        if base not in turns:
            missing.append(entry["name"])
            continue
        k = max(1, round(turns[base] * 0.5))
        path = resolve(entry["src"]) / "intervention.json"
        change = json.loads(path.read_text(encoding="utf-8"))
        change.update({"inject_after_executor_requests": k, "baseline_executor_requests": turns[base]})
        path.write_text(json.dumps(change, indent=1), encoding="utf-8")
        print(f"{entry['name']}: base {base} took {turns[base]} requests alone -> send after {k}")
    if missing:
        raise SystemExit(f"no A run found for: {', '.join(missing)}")


def main() -> None:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--data", required=True)
    b.add_argument("--image", required=True)
    b.add_argument("--limitations")
    b.add_argument("--per-type", type=int, default=5)
    b.add_argument("--cancel", type=int, default=5)
    b.add_argument("--seed", type=int, default=0)
    b.add_argument("--out", default=str(OUT))
    g = sub.add_parser("gate")
    g.add_argument("--out", default=str(OUT))
    g.add_argument("--only")
    g.add_argument("--workers", type=int, default=3)
    p = sub.add_parser("passed")
    p.add_argument("--out", default=str(OUT))
    k = sub.add_parser("set-k")
    k.add_argument("jobs", nargs="+")
    k.add_argument("--out", default=str(OUT))
    args = parser.parse_args()
    {"build": build, "gate": gate, "passed": passed, "set-k": set_k}[args.cmd](args)


if __name__ == "__main__":
    main()
