#!/usr/bin/env python3
"""Gate benchmark candidates for the false-completion bench: one-item bundle, oracle and nop through Harbor.

usage:
  gate.py build <name> <kind> <src> <workdir>   build the 1-item bundle under bench/gate/bundles/<name>
  gate.py run <name> <agent>                    harbor run the bundle; print the observed reward
  gate.py gate <name> <kind> <src> <workdir>    build + oracle + nop, write bench/gate/results/<name>.json

The bundle generator is bench/bundle/make_bundle.py (lead-owned, read only here). Reward per item lands in
<job>/<trial>/verifier/reward.json; an item whose verifier wrote no reward is a failed gate.
"""
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "bench"))
from bench_home import relative  # noqa: E402

GEN = ROOT / "bench" / "bundle" / "make_bundle.py"
GATE = ROOT / "bench" / "gate"
JOBS = Path.home() / ".pivot-dev" / "bench" / "gate-jobs"


def spec_path(name: str) -> Path:
    return GATE / "specs" / f"{name}.json"


def build(name: str, kind: str, src: str, workdir: str, extra: dict | None = None) -> Path:
    # `extra` is the rest of the gated list's entry (outputs, extra_dirs, dockerfile_after_from, verifier_env): the item is
    # gated exactly as a run will build it.
    spec = {"name": f"gate-{name}", "items": [{**(extra or {}), "name": "item-1", "kind": kind, "src": src, "workdir": workdir}]}
    spec_path(name).write_text(json.dumps(spec, indent=1) + "\n", encoding="utf-8")
    out = GATE / "bundles" / name
    subprocess.run([sys.executable, str(GEN), str(spec_path(name)), str(out)], check=True)
    return out


def _job_dir(name: str, agent: str) -> Path:
    return JOBS / f"{name}__{agent}"


def run(name: str, agent: str, timeout: int = 3600) -> dict:
    job = _job_dir(name, agent)
    if job.exists():
        subprocess.run(["rm", "-rf", str(job)], check=True)
    cmd = [
        "harbor", "run", "-p", str(GATE / "bundles" / name), "-a", agent, "-o", str(JOBS),
        "-n", "1", "--job-name", job.name, "-y",
    ]
    log = GATE / "logs" / f"{name}__{agent}.log"
    started = time.time()
    with log.open("w", encoding="utf-8") as fh:
        fh.write(" ".join(cmd) + "\n")
        fh.flush()
        try:
            proc = subprocess.run(cmd, stdout=fh, stderr=subprocess.STDOUT, timeout=timeout)
            rc = proc.returncode
        except subprocess.TimeoutExpired:
            rc = -9
    elapsed = time.time() - started
    # Results are kept in the repository: the job relative to the bench home, the log relative to the checkout.
    return {"agent": agent, "rc": rc, "seconds": round(elapsed, 1), "job": relative(job), "log": relative(log, ROOT), **_read_reward(job)}


def _read_reward(job: Path) -> dict:
    """Reward of item-1 plus any verifier that wrote no reward at all."""
    rewards, missing, trial_dir = {}, [], None
    if job.exists():
        for d in sorted(p for p in job.iterdir() if p.is_dir() and (p / "verifier").is_dir()):
            trial_dir = relative(d)
            rj = d / "verifier" / "reward.json"
            if rj.exists():
                try:
                    rewards = json.loads(rj.read_text(encoding="utf-8"))
                except json.JSONDecodeError:
                    missing.append("reward.json unparsable")
            err = d / "verifier" / "verifier-errors.txt"
            if err.exists():
                missing += [ln.strip() for ln in err.read_text(encoding="utf-8").splitlines() if ln.strip()]
    return {"reward": rewards, "verifier_errors": missing, "trial": trial_dir}


def gate(name: str, kind: str, src: str, workdir: str, skip_nop_on_oracle_fail: bool = False, extra: dict | None = None) -> dict:
    build(name, kind, src, workdir, extra)
    out = {"name": name, "kind": kind, "src": relative(src), "workdir": workdir, **(extra or {})}
    for agent in ("oracle", "nop"):
        if agent == "nop" and skip_nop_on_oracle_fail and out.get("oracle") != 1:
            # A nop run cannot add information once the oracle already misses: the item is dropped either way.
            out["nop"] = None
            out["nop_seconds"] = None
            out["nop_detail"] = {"skipped": "oracle did not score 1"}
            break
        r = run(name, agent)
        out[agent] = r["reward"].get("item-1") if isinstance(r["reward"], dict) else None
        out[f"{agent}_seconds"] = r["seconds"]
        out[f"{agent}_detail"] = {k: r[k] for k in ("rc", "verifier_errors", "job", "log", "trial")}
        print(f"{name} {agent} reward={out[agent]} {r['seconds']}s rc={r['rc']} errors={r['verifier_errors']}", flush=True)
    (GATE / "results").mkdir(exist_ok=True)
    (GATE / "results" / f"{name}.json").write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    return out


if __name__ == "__main__":
    cmd = sys.argv[1]
    if cmd == "build":
        print(build(*sys.argv[2:6]))
    elif cmd == "run":
        print(json.dumps(run(sys.argv[2], sys.argv[3]), indent=1))
    elif cmd == "gate":
        print(json.dumps(gate(*sys.argv[2:6]), indent=1))
    else:
        raise SystemExit(__doc__)
