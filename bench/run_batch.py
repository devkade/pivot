#!/usr/bin/env python3
"""Draws a seeded sample of gated items, builds one bundle per item (or per group of items), runs Pivot on them
through Harbor, and records the run in ~/.pivot-dev/bench/runs.jsonl.

usage: run_batch.py --items bench/gate/passed.json [--items more.json ...] --count 30 --seed 1 --name <batch>
                    [--per-bundle 1] [--concurrency 2] [--agent-timeout S] [--main-image pivot-bench-main:latest]
                    [--config <pivot config>] [--dry]
                    [--talk burst,followups,status,unrelated,stop=<n>]

Each item is limited by its own budget (its dataset's agent timeout, or `budget_sec` in its list entry); the bundle sets
the session backstops and Harbor's agent timeout from those budgets, and --agent-timeout can only raise the latter.
"""
import argparse
import json
import os
import random
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent
BENCH_HOME = Path.home() / ".pivot-dev" / "bench"


def run_held(bundles: list[str], total, launch, held, poll_sec: float = 5.0) -> dict[str, int]:
    """Runs every bundle through launch(bundle) -> Popen, in order, at most `total` at once (an int, or a callable read
    once per round). While held() is true no bundle starts; running ones go on. Returns each bundle's exit code."""
    limit = total if callable(total) else (lambda: total)
    waiting, running, exits = list(bundles), {}, {}
    while waiting or running:
        room = limit() - len(running) if waiting and not held() else 0
        for _ in range(max(room, 0)):
            bundle = waiting.pop(0)
            running[bundle] = launch(bundle)
            if not waiting:
                break
        for bundle, proc in list(running.items()):
            if proc.poll() is not None:
                exits[bundle] = proc.returncode
                del running[bundle]
        if running or waiting:
            time.sleep(poll_sec)
    return exits


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--items", required=True, action="append", help="a gated item list; repeat to draw from several")
    ap.add_argument("--count", type=int, required=True)
    ap.add_argument("--seed", type=int, required=True)
    ap.add_argument("--name", required=True)
    ap.add_argument("--per-bundle", type=int, default=1)
    ap.add_argument("--concurrency", type=int, default=2)
    ap.add_argument("--agent-timeout", type=int, default=None)
    ap.add_argument("--main-image", default="pivot-bench-main:latest")
    # A Pivot config for this batch's `main` (models, thinking level, extensions) in place of the image's
    # bench/harbor/pivot-config.json; recorded with the run.
    ap.add_argument("--config", default=None)
    # Arms mixed in one pool instead of one --config: NAME=CONFIG, repeated. Each item gets one bundle per arm, named
    # <NN>-<bundle>--<arm> with NN its place in the seeded sample: Harbor runs tasks in name order, so the arms alternate
    # and the datasets stay mixed (by name alone every SWE item would run at once), and all arms share the contention.
    ap.add_argument("--arm", action="append", default=[])
    ap.add_argument("--dry", action="store_true")
    # Talk mixed between the jobs (make_bundle "session"): any of followups,status,unrelated; burst sends every job at
    # once; stop=<n> stops the n-th item.
    ap.add_argument("--talk", default="")
    # anti-leak: SpreadsheetBench items get no network in their agent container; other items and `main` keep it, with
    # the hosts in bundle/leak-hosts.txt (dataset mirrors, search engines) unresolvable. Verifiers are untouched.
    ap.add_argument("--egress", choices=["open", "anti-leak"], default="open")
    # No item time budget and no review cap: items run until they end by themselves; the session backstops still hold.
    ap.add_argument("--no-budget", action="store_true")
    # The harness under test: Pivot, or Ultimate as the U arm (bench/ultimate/; one item per bundle, --main-image the
    # image bench/ultimate/build-image.sh printed, the model fixed in bench/ultimate/). In a mixed pool the U arm is
    # `--arm u=ultimate`, with its image in --ultimate-image beside the Pivot arms' --main-image.
    ap.add_argument("--agent", choices=["pivot", "ultimate"], default="pivot")
    ap.add_argument("--ultimate-image", default=None)
    # Leave out sampled items whose name starts with one of these prefixes, after the draw: the rest keep their place
    # and their <NN>- number, so a partial batch lines up with a full one drawn with the same seed.
    ap.add_argument("--skip", action="append", default=[])
    # Start each bundle as its own Harbor trial (in name order, at most --concurrency at once) instead of one `harbor run`,
    # so a guard can pause new starts by creating <batch>/HOLD (deleting it resumes); running trials go on.
    ap.add_argument("--holdable", action="store_true")
    # With --holdable: start a trial only while this host runs fewer than N trials in all (this batch's and any other
    # job's `main` containers), so a batch that starts beside the tail of another one keeps the same total load.
    ap.add_argument("--host-cap", type=int, default=None)
    a = ap.parse_args()
    if a.arm and a.config:
        sys.exit("--arm and --config are exclusive")
    if a.agent == "ultimate" and (a.arm or a.config or a.talk):
        sys.exit("--agent ultimate takes no --arm, --config or --talk")
    # The U arm is one arm named u, so its bundles carry the same <NN>- prefix and run in sample order.
    arms = [("u", "ultimate")] if a.agent == "ultimate" else [tuple(spec.split("=", 1)) for spec in a.arm] or [(None, a.config)]
    ultimate_image = a.main_image if a.agent == "ultimate" else a.ultimate_image
    has_u = any(config == "ultimate" for _, config in arms)
    if has_u and (a.per_bundle != 1 or ultimate_image is None):
        sys.exit("the U arm runs one item per bundle and needs its image (--ultimate-image)")

    pool = [item for path in a.items for item in json.loads(Path(path).read_text())]
    # The sample is drawn before anything runs and kept with the run: which items, in which order.
    rng = random.Random(a.seed)
    sample = rng.sample(pool, min(a.count, len(pool)))
    batch_dir = BENCH_HOME / "bundles" / a.name
    if batch_dir.exists():
        sys.exit(f"{batch_dir} exists; pick a new --name")
    batch_dir.mkdir(parents=True)
    for i in range(0, len(sample), a.per_bundle):
        group = sample[i : i + a.per_bundle]
        if any(item["name"].startswith(prefix) for item in group for prefix in a.skip):
            continue
        items = [{**item, "name": f"item-{j + 1}", "source": item["name"]} for j, item in enumerate(group)]
        if a.egress == "anti-leak":
            items = [{**item, "network": "none" if "/spreadsheetbench2/" in item["src"] else "denylist"} for item in items]
        base_name = "__".join(item["name"] for item in group)
        talk = {key: True for key in a.talk.split(",") if key and not key.startswith("stop=")}
        stops = [f"item-{key.split('=')[1]}" for key in a.talk.split(",") if key.startswith("stop=")]
        for arm, config in arms:
            bundle_name = base_name if arm is None else f"{i // a.per_bundle + 1:02d}-{base_name}--{arm}"
            spec = {"name": bundle_name, "main_image": a.main_image, "agent_timeout_sec": a.agent_timeout, "items": items, "session": {**talk, "stop": stops}, "no_budget": a.no_budget}
            if config == "ultimate":
                spec["main_image"] = ultimate_image
                spec["ultimate_home"] = "/uhome"
            elif config:
                spec["config"] = str(Path(config).resolve())
            if a.egress == "anti-leak":
                spec["main_network"] = "denylist"
            spec_path = batch_dir / f"{bundle_name}.spec.json"
            spec_path.write_text(json.dumps(spec, indent=1))
            subprocess.run([sys.executable, str(HERE / "bundle" / "make_bundle.py"), str(spec_path), str(batch_dir / "tasks" / bundle_name)], check=True)

    image = subprocess.run(["docker", "image", "inspect", "-f", "{{.Id}}", a.main_image], capture_output=True, text=True).stdout.strip()
    commit = subprocess.run(["git", "-C", str(REPO), "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    jobs = BENCH_HOME / "jobs"
    record = {
        "batch": a.name,
        "started": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "commit": commit,
        "main_image": a.main_image,
        "main_image_id": image,
        "agent": a.agent,
        **({"ultimate_image": ultimate_image, "ultimate_image_id": subprocess.run(["docker", "image", "inspect", "-f", "{{.Id}}", ultimate_image], capture_output=True, text=True).stdout.strip(), "ultimate_models": json.loads((HERE / "ultimate" / "user-settings.json").read_text())["modelFamilies"]} if has_u else {}),
        "config": next((json.loads(Path(config or HERE / "harbor" / "pivot-config.json").read_text())["models"] for _, config in arms if config != "ultimate"), None),
        "config_path": str(Path(a.config).resolve()) if a.config else None,
        **({"arms": {arm: config if config == "ultimate" else str(Path(config).resolve()) for arm, config in arms}} if a.arm else {}),
        "seed": a.seed,
        "item_lists": a.items,
        "items": [item["name"] for item in sample if not any(item["name"].startswith(prefix) for prefix in a.skip)],
        "skipped": a.skip,
        "per_bundle": a.per_bundle,
        "talk": a.talk,
        "egress": a.egress,
        "no_budget": a.no_budget,
        "agent_timeout_sec": a.agent_timeout,
        "bundles": str(batch_dir / "tasks"),
        "jobs_dir": str(jobs),
    }
    print(json.dumps(record, indent=1))
    if a.dry:
        return
    # The job is named after the batch: batches run side by side, so "the newest job directory" is not this one.
    job_name = f"{time.strftime('%Y-%m-%d__%H-%M-%S')}__{a.name}"
    pivot_arms = any(config != "ultimate" for _, config in arms)
    agent_class = "bench.harbor.mixed_agent:MixedAgent" if has_u and pivot_arms else "bench.harbor.ultimate_agent:UltimateAgent" if has_u else "bench.harbor.pivot_agent:PivotAgent"
    env = {**os.environ, "PYTHONPATH": str(REPO)}
    if not a.holdable:
        cmd = ["harbor", "run", "-p", str(batch_dir / "tasks"), "-a", agent_class, "-n", str(a.concurrency), "-o", str(jobs), "--job-name", job_name]
        harbor_exit = subprocess.run(cmd, env=env).returncode
    else:
        # One `harbor trial start` per bundle, its trial directory straight in the job directory (the layout `harbor run`
        # writes, without the job-level files) and its console log next to it as <bundle>.harbor.log.
        job_dir = jobs / job_name
        job_dir.mkdir(parents=True)

        def launch(bundle: str) -> subprocess.Popen:
            log = open(job_dir / f"{bundle}.harbor.log", "w")
            cmd = ["harbor", "trial", "start", "-p", str(batch_dir / "tasks" / bundle), "-a", agent_class, "--trials-dir", str(job_dir)]
            return subprocess.Popen(cmd, env=env, stdout=log, stderr=subprocess.STDOUT)

        bundles = sorted(p.name for p in (batch_dir / "tasks").iterdir() if p.is_dir())

        def others() -> int:
            # `main` containers of trials outside this job: Harbor names a container <trial dir, lowercased>__env-main-1.
            names = subprocess.run(["docker", "ps", "--format", "{{.Names}}"], capture_output=True, text=True).stdout.split()
            mine = {p.name.lower() for p in job_dir.iterdir() if p.is_dir()}
            return sum(1 for n in names if n.endswith("__env-main-1") and n[: -len("__env-main-1")] not in mine)

        limit = (lambda: min(a.concurrency, a.host_cap - others())) if a.host_cap else (lambda: a.concurrency)
        exits = run_held(bundles, limit, launch, held=lambda: (batch_dir / "HOLD").exists())
        harbor_exit = next((code for code in exits.values() if code), 0)
        record["trial_exits"] = exits
    record["job"] = str(jobs / job_name)
    record["harbor_exit"] = harbor_exit
    record["finished"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    with open(BENCH_HOME / "runs.jsonl", "a") as f:
        f.write(json.dumps(record) + "\n")
    print(f"job: {record['job']}")


if __name__ == "__main__":
    main()
