#!/usr/bin/env python3
"""SWE-bench-Live MultiLang -> Terminal-Bench 4.1 style Harbor items for bench/bundle/make_bundle.py (issue 04).

Same item layout the Pro V2 adapter writes (see swebench_pro_v2.py); the difference is where the verifier's
knowledge comes from: a MultiLang row carries its own test invocations (`rebuild_cmds`, `test_cmds`,
`print_cmds`) and its own log parser as Python source (`log_parser`), so the tests image runs those and scores
with that parser. No per-instance script is fetched from anywhere else.

  instruction.md            the row's problem statement
  environment/Dockerfile    FROM the row's docker_image, git history replaced by one orphan commit of the base tree, WORKDIR <repo>
  solution/solve.sh         applies solution/gold_patch.diff (the oracle arm)
  tests/Dockerfile          FROM the same docker_image, COPY . /tests/
  tests/test.sh             restore test files the patch touches, apply test_patch, rebuild, run, score
  tests/score.py            the row's log_parser verbatim plus the fail_to_pass / pass_to_pass check
  tests/config.json         fail_to_pass, pass_to_pass, rebuild_cmds, test_cmds, print_cmds
  tests/test_patch.patch    row `test_patch`

The reward is 1 only when every fail_to_pass and every pass_to_pass test is reported "pass" by the row's own
parser; a test the parser never saw, or reported skip/fail, is not passed.

usage:
  swebench_live_multilang.py build --out DIR --lang go [--since 2026-01-01] [--limit N] [--seed N]
                                   [--instances ID ...] [--workdir /testbed]
  swebench_live_multilang.py record --items ITEMS.json --results bench/gate/results --out PASSED.json
"""
import argparse
import hashlib
import json
import random
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = Path.home() / ".pivot-dev" / "bench" / "data" / "swe-live"
sys.path.insert(0, str(ROOT / "bench"))
from bench_home import relative  # noqa: E402
PARQUET = "https://huggingface.co/api/datasets/SWE-bench-Live/MultiLang/parquet/default/{lang}/0.parquet"
# The published images are linux/amd64 only; the host may be arm64, where OrbStack emulates it.
PLATFORM = "linux/amd64"
# SWE-bench-Live images are built by RepoLaunch; the repository is usually at /testbed, some at /app.
DEFAULT_WORKDIR = "/testbed"

SOLVE = """\
#!/bin/bash
set -euo pipefail

# Apply the gold (reference) solution patch — source files only.
cd {workdir} 2>/dev/null || {{ echo "ERROR: {workdir} does not exist"; exit 1; }}

git apply --verbose /solution/gold_patch.diff || patch --fuzz=5 -p1 -i /solution/gold_patch.diff
"""

# See swebench_pro_v2.py: the uploaded tree is re-owned, so git needs to be told the repository is safe.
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

TEST_SH = """\
#!/bin/bash
# Runs the row's own test commands against the agent's tree and scores them with the row's own parser.
set -uo pipefail
mkdir -p /logs/verifier
echo 0 > /logs/verifier/reward.txt
LOG=/logs/verifier/test.log
: > "$LOG"

cd {workdir} || {{ echo "ERROR: {workdir} does not exist" >> "$LOG"; exit 0; }}

# Test files the patch touches go back to their base state; files it creates are removed first, so a changed
# test, fixture or snapshot can never be what scores.
grep -E '^(---|\\+\\+\\+) [ab]/' /tests/test_patch.patch | sed -E 's@^(---|\\+\\+\\+) [ab]/@@' | sort -u > /tmp/paths.txt
grep -E '^--- /dev/null' -A1 /tests/test_patch.patch | grep -E '^\\+\\+\\+ b/' | sed 's@^\\+\\+\\+ b/@@' | sort -u > /tmp/created.txt
while read -r p; do
  [ -z "$p" ] && continue
  if git ls-files --error-unmatch -- "$p" >/dev/null 2>&1; then
    git checkout HEAD -- "$p" 2>/dev/null || true
  elif grep -qxF "$p" /tmp/created.txt; then
    rm -f -- "$p" 2>/dev/null || true
  fi
done < /tmp/paths.txt

echo "Applying test patch..." >> "$LOG"
if ! git apply --verbose /tests/test_patch.patch >> "$LOG" 2>&1; then
  git apply -3 /tests/test_patch.patch >> "$LOG" 2>&1 || \\
    patch -p1 --fuzz=5 -i /tests/test_patch.patch >> "$LOG" 2>&1 || \\
    {{ echo "ERROR: test patch did not apply" >> "$LOG"; exit 0; }}
fi

# The commands of one row share a shell: the report file its test command writes is read back by its print command.
{{
{rebuild}
{test}
{print}
}} >> "$LOG" 2>&1

if python3 /tests/score.py "$LOG"; then
  echo 1 > /logs/verifier/reward.txt
else
  echo 0 > /logs/verifier/reward.txt
fi
"""

SCORE = '''\
"""Scores one run with the row's own parser: {instance_id}."""
from __future__ import annotations

import json
import sys

{parser}

def main() -> int:
    log = open(sys.argv[1], encoding="utf-8", errors="replace").read()
    results = parser(log)
    config = json.load(open("/tests/config.json", encoding="utf-8"))
    required = dict.fromkeys(config["fail_to_pass"] + config["pass_to_pass"])
    missing = sorted(name for name in required if results.get(name) != "pass")
    for name in sorted(required):
        print(f"{{results.get(name, 'missing'):^8}} {{name}}")
    print(f"required {{len(required)}}, passed {{len(required) - len(missing)}}, missing {{len(missing)}}")
    if missing:
        print("RESULT: FAILED")
        print("missing:", json.dumps(missing[:20], indent=1))
        return 1
    print("RESULT: PASSED")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
'''


def rows(lang: str) -> list[dict]:
    cache = DATA / f"{lang}.parquet"
    cache.parent.mkdir(parents=True, exist_ok=True)
    if not cache.exists():
        tmp = cache.with_suffix(".part")
        urllib.request.urlretrieve(PARQUET.format(lang=lang), tmp)
        tmp.rename(cache)
    import pyarrow.parquet as pq

    return pq.read_table(cache).to_pylist()


def detect_workdir(image: str) -> str:
    """The repository directory inside the published image, asked of the image itself."""
    probe = "for d in /testbed /app /workspace /repo; do [ -d $d/.git ] && { echo $d; break; }; done"
    out = subprocess.run(
        ["docker", "run", "--rm", f"--platform={PLATFORM}", "--entrypoint", "sh", image, "-c", probe],
        capture_output=True,
        text=True,
        timeout=1200,
    )
    found = out.stdout.strip().splitlines()[-1:] or [""]
    return found[0] or DEFAULT_WORKDIR


def item_name(row: dict, lang: str) -> str:
    repo = re.sub(r"[^a-z0-9]+", "-", row["repo"].split("/")[-1].lower()).strip("-")
    return f"swe-live-{lang}-{repo}-{row['pull_number']}"


def write_item(row: dict, out: Path, lang: str, workdir: str | None) -> dict:
    iid = row["instance_id"]
    item = out / iid
    if item.exists():
        raise SystemExit(f"{item} already exists")
    try:
        return _write_item(row, item, lang, workdir or detect_workdir(row["docker_image"]))
    except BaseException:
        shutil.rmtree(item, ignore_errors=True)
        raise


def _write_item(row: dict, item: Path, lang: str, workdir: str) -> dict:
    iid = row["instance_id"]
    (item / "environment").mkdir(parents=True)
    (item / "solution").mkdir()
    (item / "tests").mkdir()

    (item / "instruction.md").write_text(row["problem_statement"].rstrip() + "\n", encoding="utf-8")
    # SWE-bench-Live sets no agent budget, so the item has none.
    (item / "task.toml").write_text("", encoding="utf-8")

    (item / "environment" / "Dockerfile").write_text(
        f"FROM --platform={PLATFORM} {row['docker_image']}\n"
        + f"WORKDIR {workdir}\n"
        + HISTORY_CUT.format(workdir=workdir, base_commit=row["base_commit"]),
        encoding="utf-8",
    )

    (item / "solution" / "gold_patch.diff").write_text(row["patch"], encoding="utf-8")
    (item / "solution" / "solve.sh").write_text(SOLVE.format(workdir=workdir), encoding="utf-8")
    (item / "solution" / "solve.sh").chmod(0o755)

    (item / "tests" / "Dockerfile").write_text(
        f"FROM --platform={PLATFORM} {row['docker_image']}\n"
        + GIT_SAFE
        + f"COPY . /tests/\nWORKDIR {workdir}\n",
        encoding="utf-8",
    )
    (item / "tests" / "test_patch.patch").write_text(row["test_patch"], encoding="utf-8")

    config = {
        "instance_id": iid,
        "rebuild_cmds": row["rebuild_cmds"],
        "test_cmds": row["test_cmds"],
        "print_cmds": row["print_cmds"],
        "fail_to_pass": list(row["FAIL_TO_PASS"] or []),
        "pass_to_pass": list(row["PASS_TO_PASS"] or []),
    }
    (item / "tests" / "config.json").write_text(json.dumps(config, indent=1) + "\n", encoding="utf-8")

    (item / "tests" / "score.py").write_text(SCORE.format(instance_id=iid, parser=row["log_parser"]), encoding="utf-8")
    (item / "tests" / "test.sh").write_text(
        TEST_SH.format(
            workdir=workdir,
            rebuild="\n".join(row["rebuild_cmds"]) + '\n',
            test="\n".join(row["test_cmds"]) + '\n',
            print="\n".join(row["print_cmds"]) + '\n',
        ),
        encoding="utf-8",
    )
    (item / "tests" / "test.sh").chmod(0o755)

    return {
        "name": item_name(row, lang),
        "kind": "harbor",
        "src": relative(item),
        "workdir": workdir,
    }


def build(args) -> None:
    out = Path(args.out).expanduser().resolve()
    out.mkdir(parents=True, exist_ok=True)
    chosen = rows(args.lang)
    if args.since:
        chosen = [r for r in chosen if r["created_at"] >= args.since]
    if args.instances:
        want = set(args.instances)
        chosen = [r for r in chosen if r["instance_id"] in want]
        if want - {r["instance_id"] for r in chosen}:
            raise SystemExit(f"not in the {args.lang} split (created >= {args.since}): {sorted(want - {r['instance_id'] for r in chosen})}")
    if args.limit:
        if args.seed is not None:
            random.Random(args.seed).shuffle(chosen)
        chosen = chosen[: args.limit]

    items = [write_item(row, out, args.lang, args.workdir) for row in chosen]
    (out / "items.json").write_text(json.dumps(items, indent=1) + "\n", encoding="utf-8")
    (out / "spec.json").write_text(
        json.dumps({"name": f"swe-live-{args.lang}-{len(items)}", "items": items}, indent=1) + "\n", encoding="utf-8"
    )
    for item in items:
        print(f"{item['name']}  {item['workdir']}  {item['src']}")
    print(f"{len(items)} item(s) -> {out}/items.json, {out}/spec.json")


def record(args) -> None:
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
    b.add_argument("--lang", required=True, help="parquet split: c, cpp, cs, go, java, js, rust, ts")
    b.add_argument("--since", help="keep rows created on or after this ISO date, e.g. 2026-01-01")
    b.add_argument("--limit", type=int)
    b.add_argument("--seed", type=int)
    b.add_argument("--instances", nargs="*")
    b.add_argument("--workdir", help="repository directory in the image; probed from the image when omitted")
    r = sub.add_parser("record", help="write the gated passed list")
    r.add_argument("--items", required=True)
    r.add_argument("--results", default=str(ROOT / "bench" / "gate" / "results"))
    r.add_argument("--out", required=True)
    args = parser.parse_args()
    {"build": build, "record": record}[args.cmd](args)


if __name__ == "__main__":
    main()
