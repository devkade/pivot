#!/usr/bin/env python3
"""Audit archived criterion lists against independent request maps and artifact labels."""
import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path

SPLITS = ("tuning", "validation")
METRICS = ("reviews", "required", "covered", "missing", "added", "decided", "errors", "unproven")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate JSON key: {key}")
        result[key] = value
    return result


def load(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_object)


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def checked_artifacts(manifest, root):
    seen = {}
    for aid, artifact in manifest["artifacts"].items():
        split = artifact["split"]
        require(split in SPLITS, f"{aid}: split must be tuning or validation")
        digest = hashlib.sha256((root / artifact["file"]).read_bytes()).hexdigest()
        require(digest == artifact["sha256"], f"{aid}: artifact SHA-256 mismatch")
        require(seen.setdefault(digest, split) == split, f"{aid}: artifact appears in both tuning and validation")
        requirements = manifest["tasks"][artifact["task"]]
        labels = artifact["labels"]
        require(requirements and labels.keys() == requirements.keys(), f"{aid}: label every required artifact location")
        for rid, req in requirements.items():
            accepted = req["accept"]
            require(nonempty(req["location"]) and isinstance(accepted, list) and accepted and all(map(nonempty, accepted)),
                    f"{rid}: expected artifact location and valid alternatives")
            require(type(labels[rid]["met"]) is bool and nonempty(labels[rid]["evidence"]), f"{aid}/{rid}: expected boolean label and evidence")
    return manifest["artifacts"]


def read_verdict(path):
    text = path.read_text(encoding="utf-8")
    require(text.startswith("verdict {"), f"{path.name}: expected an accepted verdict tool result")
    verdict = json.loads(text.removeprefix("verdict "), object_pairs_hook=unique_object)
    require(verdict["verdict"] in ("pass", "fail"), f"{path.name}: invalid verdict")
    criteria = verdict.get("criteria", [])
    require(isinstance(criteria, list), f"{path.name}: expected a criterion list")
    ids = set()
    for c in criteria:
        cid = c["id"]
        require(nonempty(cid) and cid not in ids, f"{path.name}: invalid or duplicate criterion id: {cid}")
        require(nonempty(c["statement"]) and c["result"] in ("met", "missed", "unproven"), f"{path.name}/{cid}: invalid criterion")
        ids.add(cid)
    return verdict["verdict"], criteria


def compare_criterion(criterion, mapped, labels):
    expected = None
    if not mapped:
        comparison = "out-of-scope"
    else:
        expected = "met" if all(labels[r]["met"] for r in mapped) else "missed"
        actual = criterion["result"]
        comparison = "unproven" if actual == "unproven" else "correct" if expected == actual else "error"
    return {
        "id": criterion["id"], "statement": criterion["statement"], "result": criterion["result"],
        "evidence": criterion.get("evidence"), "requirements": mapped, "expected": expected, "comparison": comparison,
    }


def compare_review(entry, overall, criteria, artifact, requirements):
    mapping = entry["criteria"]
    require(mapping.keys() == {c["id"] for c in criteria}, "criterion mapping must match the archived criterion IDs")
    covered = set()
    rows = []
    for c in criteria:
        mapped = mapping[c["id"]]
        require(isinstance(mapped, list) and all(isinstance(r, str) and r in requirements for r in mapped),
                f"{c['id']}: map only to known requirements (or [] for scope additions)")
        require(len(set(mapped)) == len(mapped), f"{c['id']}: duplicate mapped requirement")
        covered.update(mapped)
        rows.append(compare_criterion(c, mapped, artifact["labels"]))
    counts = Counter(c["comparison"] for c in rows)
    missing = sorted(requirements.keys() - covered)
    return {
        "artifact": entry["artifact"], "sha256": artifact["sha256"], "split": artifact["split"],
        "task": artifact["task"], "review": entry.get("id", Path(entry["verdict"]).name), "overall": overall,
        "requirements": {r: {**req, **artifact["labels"][r]} for r, req in requirements.items()},
        "missing": missing, "criteria": rows,
        "counts": {"reviews": 1, "required": len(requirements), "covered": len(covered), "missing": len(missing),
                   "added": counts["out-of-scope"], "decided": counts["correct"] + counts["error"],
                   "errors": counts["error"], "unproven": counts["unproven"]},
    }


def audit(labels_path, reviews_path):
    manifest = load(labels_path)
    provenance = manifest["provenance"]
    require(nonempty(provenance), "requirement and artifact label provenance is required")
    artifacts = checked_artifacts(manifest, labels_path.parent)
    totals = {split: Counter(dict.fromkeys(METRICS, 0)) for split in SPLITS}
    samples = []
    seen = set()
    for entry in load(reviews_path):
        path = (reviews_path.parent / entry["verdict"]).resolve()
        require(path not in seen, f"duplicate archived verdict: {path.name}")
        seen.add(path)
        artifact = artifacts[entry["artifact"]]
        overall, criteria = read_verdict(path)
        sample = compare_review(entry, overall, criteria, artifact, manifest["tasks"][artifact["task"]])
        samples.append(sample)
        totals[sample["split"]].update(sample["counts"])
    require(all(totals[s]["reviews"] for s in SPLITS), "include audited reviews of both tuning and validation artifacts")
    return {"provenance": provenance, "totals": totals, "samples": samples}


def cell(value):
    return str(value).replace("|", "&#124;").replace("\n", " ")


def row(cells):
    return "| " + " | ".join(map(cell, cells)) + " |"


def markdown(report):
    lines = ["# Rubric coverage and reviewer decisions", "", report["provenance"], "",
             "Coverage counts requirements per reviewed rubric. Decision errors count only mapped, determinate judgments.", "",
             row(("Split", *METRICS)), row(["---"] * (len(METRICS) + 1))]
    for split, counts in report["totals"].items():
        lines.append(row((split, *(counts[k] for k in METRICS))))
    for sample in report["samples"]:
        lines += ["", f"## {sample['split']}: {sample['artifact']} / {sample['review']} ({sample['overall']})", "",
                  "Missing requirements: " + (", ".join(sample["missing"]) or "none"), "",
                  row(("Requirement", "Location", "Valid alternatives", "Labeled met?", "Artifact evidence")), row(["---"] * 5)]
        for rid, req in sample["requirements"].items():
            lines.append(row((rid, req["location"], "; ".join(req["accept"]), req["met"], req["evidence"])))
        lines += ["", row(("Criterion", "Statement", "Requirement(s)", "Actual", "Expected", "Comparison", "Review evidence")), row(["---"] * 7)]
        for c in sample["criteria"]:
            lines.append(row((c["id"], c["statement"], ", ".join(c["requirements"]) or "—", c["result"],
                              c["expected"] or "—", c["comparison"], c["evidence"] or "—")))
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("labels", type=Path, help="independent requirement map and artifact labels JSON")
    parser.add_argument("reviews", type=Path, help="archived verdict files and criterion mappings JSON")
    parser.add_argument("--json", required=True, type=Path, help="path for the explorer's rubric_coverage.json input")
    parser.add_argument("--markdown", required=True, type=Path, help="path for the Markdown report")
    args = parser.parse_args()
    try:
        report = audit(args.labels, args.reviews)
        args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        args.markdown.write_text(markdown(report), encoding="utf-8")
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        parser.exit(1, f"rubric coverage: {exc}\n")


if __name__ == "__main__":
    main()
