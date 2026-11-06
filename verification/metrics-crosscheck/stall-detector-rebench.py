#!/usr/bin/env python3
"""Runs two heuristic stall detectors over a sample of nebius/SWE-rebench-openhands-trajectories and compares them with
the labels the dataset carries. Fetches 8 x 40 rows through the HF datasets-server (no 2GB download).

  python3 stall-detector-rebench.py [--refetch]

Labels: exit_status "maximum iteration" (stand-in for a stall or loop) and resolved (hidden-test result).
Also prints the share of runs that submitted (claimed done) but were unresolved, a base rate for a false completion claim.
"""
import json, os, re, statistics, sys, time, urllib.request

CACHE = os.path.join(os.environ.get("TMPDIR", "/tmp"), "rebench-sample.json")
B = "https://datasets-server.huggingface.co"


def get(url):
    for _ in range(3):
        try:
            return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "x"}), timeout=180).read().decode())
        except Exception:
            time.sleep(2)
    return {}


def fetch():
    rows = []
    for off in (0, 9000, 18000, 27000, 36000, 45000, 54000, 63000):
        j = get(f"{B}/rows?dataset=nebius/SWE-rebench-openhands-trajectories&config=default&split=train&offset={off}&length=40")
        for x in j.get("rows", []):
            r = x["row"]
            rows.append({k: r[k] for k in ("trajectory_id", "instance_id", "repo", "exit_status", "resolved", "trajectory")})
    json.dump(rows, open(CACHE, "w"))
    return rows


rows = fetch() if "--refetch" in sys.argv or not os.path.exists(CACHE) else json.load(open(CACHE))
WRITE_BASH = re.compile(r"(\bgit\s+(add|commit|apply|stash)\b|\bsed\s+-i\b|\btee\b|(?<![0-9&>])>\s*[\w./\"']|<<\s*['\"]?EOF|\bpatch\b\s|\bmv\b|\bcp\b|\brm\b)")


def calls(traj):
    out = []
    for m in traj:
        if m.get("role") == "assistant" and m.get("tool_calls"):
            for tc in m["tool_calls"]:
                f = tc.get("function", {})
                try:
                    a = json.loads(f.get("arguments") or "{}")
                except Exception:
                    a = {"_raw": f.get("arguments")}
                out.append((f.get("name"), a))
    return out


def is_progress(name, a):
    if name == "str_replace_editor":
        return a.get("command") in ("create", "str_replace", "insert")
    if name == "execute_bash":
        return bool(WRITE_BASH.search(a.get("command", "") or ""))
    return False


def analyse(traj):
    cs = calls(traj)
    prog = [is_progress(*c) for c in cs]
    run = best = 1
    for i in range(1, len(cs)):
        run = run + 1 if json.dumps(cs[i], sort_keys=True) == json.dumps(cs[i - 1], sort_keys=True) else 1
        best = max(best, run)
    gap = best_gap = 0
    for p in prog:
        gap = 0 if p else gap + 1
        best_gap = max(best_gap, gap)
    first = next((i for i, p in enumerate(prog) if p), None)
    return {"rep": best, "gap": best_gap, "first": first}


res = []
for r in rows:
    a = analyse(r["trajectory"])
    a.update(maxit="maximum iteration" in r["exit_status"], resolved=r["resolved"], submit=r["exit_status"] == "submit")
    res.append(a)
n = len(res)
sub = [x for x in res if x["submit"]]
print(f"trajectories {n} | submit {len(sub)} | max-iteration {sum(x['maxit'] for x in res)} | resolved {sum(x['resolved'] for x in res)}")
bad = sum(1 for x in sub if not x["resolved"])
print(f"submitted but unresolved: {bad}/{len(sub)} = {bad / len(sub):.2f}")


def conf(flag, label, name):
    tp = sum(1 for x in res if flag(x) and label(x))
    fp = sum(1 for x in res if flag(x) and not label(x))
    fn = sum(1 for x in res if not flag(x) and label(x))
    pr = tp / (tp + fp) if tp + fp else float("nan")
    rc = tp / (tp + fn) if tp + fn else float("nan")
    print(f"  {name:46s} flagged {tp + fp:3d} | TP {tp} FP {fp} FN {fn} | precision {pr:.2f} recall {rc:.2f}")


print("against 'hit the max-iteration limit':")
for K in (3, 5, 8):
    conf(lambda x, K=K: x["rep"] >= K, lambda x: x["maxit"], f"identical call repeated >= {K}x in a row")
for T in (20, 30, 40, 60):
    conf(lambda x, T=T: x["gap"] >= T, lambda x: x["maxit"], f"no write/edit for >= {T} steps")
print("against 'unresolved':")
conf(lambda x: x["rep"] >= 5 or x["gap"] >= 40, lambda x: not x["resolved"], "repeat>=5 OR gap>=40")
print("steps to first write, median: resolved", statistics.median([x["first"] for x in res if x["resolved"] and x["first"] is not None]),
      "| unresolved", statistics.median([x["first"] for x in res if not x["resolved"] and x["first"] is not None]))
