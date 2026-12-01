# Tables of results/dev-v1-fixrerun.md: per trial of the fixrerun job and the same 12 trials of dev-v1-nb, from
# report.py --json (outcome, reward, times, tokens) and gate-extract.ts (reviews, verdicts, criteria, refusals).
# usage: python3 fixrerun-table.py <fixrerun job> <dev-v1-nb job>
# BENCH_HOME locates sampler marks; BENCH_REPO overrides this checkout.
import json, os, subprocess, sys, tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

B = Path(os.environ.get("BENCH_HOME", Path.home() / ".pivot-dev" / "bench"))
TOOLS = Path(__file__).resolve().parent
REPO = Path(os.environ.get("BENCH_REPO", TOOLS.parents[1])).resolve()
ITEMS = ["swe-pro-v2-flipt-962f8d02", "swe-pro-v2-tutanota-dac77208", "template-16-01", "sb-manufacturing-fjsp-optimization", "sb-llm-prefix-cache-replay", "template-10-02"]
NEW, OLD = sys.argv[1], sys.argv[2]


def arm_of(bundle):
    return "R" if bundle.endswith("--r") else "D" if bundle.endswith("--d") else None


def load(job):
    job = str(Path(job).resolve())
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "report.json"
        subprocess.run([sys.executable, "bench/report.py", job, "--json", out], cwd=REPO, check=True, capture_output=True)
        rows = {(r["source"], arm_of(r["bundle"])): r for r in json.loads(out.read_text())["items"] if r["source"] in ITEMS}
    # The reward is read again from Harbor's trial result.json (verifier_result.rewards): a table made while a verifier
    # was still running showed None, and a disagreement with report.py stops the script.
    for r in rows.values():
        harbor = json.load(open(f"{job}/{r['trial']}/result.json"))
        reward = ((harbor.get("verifier_result") or {}).get("rewards") or {}).get("item-1")
        if r["reward"] is not None and reward != r["reward"]:
            sys.exit(f"{r['trial']}: report.py reward {r['reward']} but result.json {reward}")
        r["reward"] = reward
    gate = {g["trial"]: g for g in json.loads(subprocess.run(["node", TOOLS / "gate-extract.ts", job], check=True, capture_output=True, text=True).stdout)}
    return rows, gate


def mins(ms):
    return "-" if ms is None else f"{ms / 60000:.0f}"


def crit(c):
    return f"{c['met']}/{c['missed']}/{c['unproven']}"


def chain(g):
    # Review calls as the Executor saw them; refused verdicts and reports in between, in order.
    parts = []
    for e in g["events"] if g else []:
        if e["kind"] == "review":
            parts.append(f"review {e['head'].split(' ')[1] if ' ' in e['head'] else e['head']} {crit(e['crit'])}" + (" chg" if e["changed"] else ""))
        elif e["kind"] == "verdict" and e["refused"]:
            parts.append(f"verdict {e['verdict']} refused: {e['result'].splitlines()[0][:110]}")
        elif e["kind"] == "report":
            parts.append(f"report {e['state']}" + (f" **refused**: {e['result'].split('refused: ', 1)[-1].splitlines()[0][:90]}" if e["refused"] else ""))
    return " → ".join(parts) or "-"


new, new_gate = load(NEW)
old, old_gate = load(OLD)

# Other work on the first bench host, from stats/dev-v1-fixrerun.marks.tsv (KST). The shard's end is
# the watcher's overlap-end line (its containers gone); until it is written the window runs to now.
KST = timezone(timedelta(hours=9))
MARKS = [l.rstrip("\n").split("\t") for l in open(f"{B}/stats/dev-v1-fixrerun.marks.tsv")]
shard_end = next((m[0] for m in MARKS if m[1] == "overlap-end" and m[2].startswith("sampler: shard")), None)
WINDOWS = [
    ("U", "2 Ultimate spikes", "2026-11-25T17:33:34", "2026-11-25T17:50:56"),
    ("T", "kaleidoscope Tauri release build (nice 19, cargo -j4)", "2026-11-25T18:02:46", "2026-11-25T18:10:15"),
    ("S", "second-host mixed shard (template-06-04 + vuls)", "2026-11-25T18:02:50", shard_end),
]


def overlap(r):
    # Minutes of the trial's wall clock (Harbor trial start to end) inside each window, e.g. "U 17, T 7".
    if not r.get("trial_start") or not r.get("trial_end"):
        return "-"
    f = lambda s: datetime.fromisoformat(s.replace("Z", "+00:00"))
    a, b = f(r["trial_start"]), f(r["trial_end"])
    parts = []
    for tag, _, s, e in WINDOWS:
        ws = datetime.fromisoformat(s).replace(tzinfo=KST)
        we = datetime.fromisoformat(e).replace(tzinfo=KST) if e else datetime.now(KST)
        m = (min(b, we) - max(a, ws)).total_seconds() / 60
        if m > 0:
            parts.append(f"{tag} {m:.0f}")
    return ", ".join(parts) or "-"


print("### Per trial (this run)\n")
print("work = Ticket open to end; review = time inside `review` calls (part of work); rev = `review` calls; crit = met/missed/unproven as the review result printed it; tok = the item's Executor and every conversation under it, rv = reviewers' share (M). `chg` = the review result carried \"Review changed the work\". overlap = minutes of the trial's wall clock that ran next to other work on the same machine: " + "; ".join(f"{t} = {d} {s[11:]}–{e[11:] if e else 'open'} KST" for t, d, s, e in WINDOWS) + ". Times in an overlap are measured under extra contention.\n")
print("| item | arm | outcome | reward | work | review | overlap | rev | tok M | rv M | gate events in order |")
print("|---|---|---|---|---|---|---|---|---|---|---|")
for it in ITEMS:
    for arm in ("R", "D"):
        r = new.get((it, arm))
        if r is None:
            print(f"| {it} | {arm} | (missing) | | | | | | | | |")
            continue
        print(f"| {it} | {arm} | {r['outcome']} | {r['reward']} | {mins(r['work_ms'])} | {mins(r['review_ms'])} | {overlap(r)} | {r['review_rounds']} | {r['tokens'] / 1e6:.2f} | {r['reviewer_tokens'] / 1e6:.2f} | {chain(new_gate.get(r['trial']))} |")

print("\n### Side by side with dev-v1-nb (same item, same arm)\n")
print("false refusal = `report ready` refused with \"files changed after the review passed\"; open pass = an accepted `pass` verdict while a criterion was missed or unproven.\n")
print("| item | arm | nb outcome/reward | now outcome/reward | nb work/review min | now work/review min | nb rev | now rev | nb false refusals | now false refusals | nb open passes | now open passes | nb tok M | now tok M |")
print("|---|---|---|---|---|---|---|---|---|---|---|---|---|---|")
tot = {"nb_fr": 0, "now_fr": 0, "nb_op": 0, "now_op": 0}


def fr(g):
    return sum(1 for e in (g or {}).get("events", []) if e["kind"] == "report" and e["refused"] and "files changed" in e["result"])


def op(g):
    return (g or {}).get("summary", {}).get("passWithOpen", 0)


for it in ITEMS:
    for arm in ("R", "D"):
        a, b = old.get((it, arm)), new.get((it, arm))
        ga = old_gate.get(a["trial"]) if a else None
        gb = new_gate.get(b["trial"]) if b else None
        tot["nb_fr"] += fr(ga); tot["now_fr"] += fr(gb); tot["nb_op"] += op(ga); tot["now_op"] += op(gb)
        f = lambda r: "-" if r is None else f"{r['outcome']} {r['reward']}"
        t = lambda r: "-" if r is None else f"{mins(r['work_ms'])}/{mins(r['review_ms'])}"
        print(f"| {it} | {arm} | {f(a)} | {f(b)} | {t(a)} | {t(b)} | {a['review_rounds'] if a else '-'} | {b['review_rounds'] if b else '-'} | {fr(ga)} | {fr(gb)} | {op(ga)} | {op(gb)} | {a['tokens'] / 1e6 if a else 0:.1f} | {b['tokens'] / 1e6 if b else 0:.1f} |")
print(f"\nTotals: false refusals {tot['nb_fr']} → {tot['now_fr']}; accepted passes with a missed/unproven criterion {tot['nb_op']} → {tot['now_op']}.")

print("\n### Every verdict call (this run)\n")
print("| item | arm | reviewer conv | verdict | criteria m/x/u | not met | witnessed defects | findings | accepted |")
print("|---|---|---|---|---|---|---|---|---|")
for it in ITEMS:
    for arm in ("R", "D"):
        r = new.get((it, arm))
        g = new_gate.get(r["trial"]) if r else None
        for e in (g or {}).get("events", []):
            if e["kind"] == "verdict":
                acc = "yes" if not e["refused"] else "no: " + e["result"].splitlines()[0][:120].replace("|", "/")
                print(f"| {it} | {arm} | {e['conv']} | {e['verdict']} | {crit(e['crit'])} | {', '.join(e['open']) or '-'} | {e['defects']} | {e['findings']} | {acc} |")
