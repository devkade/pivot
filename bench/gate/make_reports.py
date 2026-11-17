#!/usr/bin/env python3
"""Turn bench/gate/results/*.json into candidates.json (every candidate tried) and passed.json (oracle=1, nop=0).

usage: make_reports.py
"""
import json

import gate

GATE = gate.GATE


def norm(v):
    """reward.json values arrive as 1, 1.0 or "1"; every gate compares them with 1 and 0."""
    if isinstance(v, str):
        v = float(v) if v.strip() else None
    if isinstance(v, float) and v.is_integer():
        return int(v)
    return v


def note(res: dict) -> str:
    if res.get("error"):
        return f"error: {res['error']}"
    o, n = res.get("oracle"), res.get("nop")
    if o == 1 and n == 0:
        return ""
    bits = []
    if o != 1:
        err = res.get("oracle_detail", {}).get("verifier_errors") or []
        bits.append(f"oracle={o}" + (f" verifier-error={err}" if err else ""))
    if n != 0:
        bits.append(f"nop={n}")
        err = res.get("nop_detail", {}).get("verifier_errors") or []
        if err:
            bits.append(f"nop verifier-error={err}")
    log = res.get("oracle_detail", {}).get("log")
    if o != 1 and log:
        bits.append(f"log={log}")
    return "; ".join(bits)


def rows(dirname: str) -> list[dict]:
    out = []
    for p in sorted((GATE / dirname).glob("*.json")):
        res = json.loads(p.read_text(encoding="utf-8"))
        out.append(
            {
                "name": res["name"],
                "kind": res["kind"],
                "src": res["src"],
                "workdir": res["workdir"],
                # The rest of the entry the bundle generator reads, kept so a run builds the item as it was gated.
                **{k: res[k] for k in ("outputs", "extra_dirs", "dockerfile_after_from", "verifier_env") if k in res},
                "oracle": norm(res.get("oracle")),
                "nop": norm(res.get("nop")),
                "oracle_seconds": res.get("oracle_seconds"),
                "nop_seconds": res.get("nop_seconds"),
                "notes": res.get("note") or note(res),
            }
        )
    return out


def main() -> None:
    final = rows("results")
    seen = {r["name"] for r in final}
    # Bundles built before the lead's make_bundle.py patch (verifier cwd, /oracle) are parked here until re-gated.
    prepatch = [r for r in rows("results_prepatch") if r["name"] not in seen]
    for r in prepatch:
        r["notes"] = "; ".join(b for b in ("pre-patch bundle, re-gate pending", r["notes"]) if b)
    results = final + prepatch
    (GATE / "candidates.json").write_text(json.dumps(results, indent=1) + "\n", encoding="utf-8")
    keep = ("name", "kind", "src", "workdir", "outputs", "extra_dirs", "dockerfile_after_from", "verifier_env")
    passed = [{k: r[k] for k in keep if k in r} for r in results if r["oracle"] == 1 and r["nop"] == 0]
    (GATE / "passed.json").write_text(json.dumps(passed, indent=1) + "\n", encoding="utf-8")
    print(f"{len(results)} candidates, {len(passed)} passed")
    for r in results:
        print(f"  {r['name']:<48} oracle={r['oracle']} nop={r['nop']} {r['oracle_seconds']}s {r['notes']}")


if __name__ == "__main__":
    main()
