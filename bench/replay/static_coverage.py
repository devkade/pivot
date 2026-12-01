#!/usr/bin/env python3
"""Compare a fixed static profile with independent verifier evidence on archived patches."""
import argparse
import ast
import json
import math
from datetime import datetime
from pathlib import Path

CHECK_STATUSES = ("pass", "diagnostics", "error", "not_run")
PROFILE_STATUSES = ("clean", "diagnostics", "incomplete")
TEST_STATUSES = ("pass", "fail", "unknown")
SWE_TEST_STATUSES = {"PASSED": "pass", "FAILED": "fail", "SKIPPED": "unknown", "ERROR": "unknown"}


def mapping(value, label):
    if not isinstance(value, dict):
        raise ValueError(f"{label}: expected an object")
    return value


def identifier(value, label):
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label}: expected a nonempty string")
    return value


def test_ids(value, label):
    if not isinstance(value, list):
        raise ValueError(f"{label}: expected a list of test IDs")
    ids = [identifier(item, label) for item in value]
    if len(ids) != len(set(ids)):
        raise ValueError(f"{label}: duplicate test ID")
    return set(ids)


def seconds(row, label):
    value = row.get("seconds")
    if value is not None and (type(value) not in (int, float) or value < 0 or not math.isfinite(value)):
        raise ValueError(f"{label}: seconds must be a finite nonnegative number or null")
    return value


def static_results(raw, profile):
    raw = mapping(raw, "static")
    if raw.keys() != profile.keys():
        raise ValueError("static checks must exactly match the fixed profile; record absent checks as not_run")
    checks = {}
    for name, value in raw.items():
        label = f"static.{name}"
        row = mapping(value, label)
        status = row.get("status")
        if status not in CHECK_STATUSES:
            raise ValueError(f"{label}: invalid checker status")
        checks[name] = {"status": status, "seconds": seconds(row, label)}
        if "detail" in row:
            checks[name]["detail"] = identifier(row["detail"], f"{label}.detail")
    statuses = {row["status"] for row in checks.values()}
    profile_status = "diagnostics" if "diagnostics" in statuses else "clean" if statuses == {"pass"} else "incomplete"
    return checks, profile_status


def read_run(row, label, expected):
    source = identifier(row.get("source"), f"{label}.source")
    results = mapping(row.get("results"), f"{label}.results")
    if set(results) - expected:
        raise ValueError(f"{label}: unexpected test {sorted(set(results) - expected)[0]!r}")
    if any(status not in TEST_STATUSES for status in results.values()):
        raise ValueError(f"{label}: test statuses must be pass, fail or unknown")
    return {"source": source, "seconds": seconds(row, label)}, results


def split_results(expected, results):
    return {
        "passed": sorted(test for test in expected if results.get(test) == "pass"),
        "failed": sorted(test for test in expected if results.get(test) == "fail"),
        "unknown": sorted(test for test in expected if results.get(test, "unknown") == "unknown"),
    }


def verdict(results):
    if results["failed"]:
        return "fail"
    return "unknown" if results["unknown"] or not results["passed"] else "pass"


def selected_results(raw, regression_tests, full, full_results):
    row = mapping(raw, "selected")
    expected = test_ids(row.get("tests"), "selected.tests")
    if expected - regression_tests:
        raise ValueError("selected.tests must be a subset of pass_to_pass")
    run, observed = read_run(row, "selected", expected)
    if run["source"] == full["source"]:
        raise ValueError("selected and full must identify separate runs")
    unselected = regression_tests - expected
    full_failed = set(full_results["failed"])
    results = split_results(expected, observed)
    return {
        **run,
        "tests": sorted(expected),
        "results": results,
        "unselected": sorted(unselected),
        "missed_failures": sorted(full_failed & unselected),
        "reproduced_failures": sorted(full_failed.intersection(results["failed"])),
        "disagreements": sorted((full_failed.intersection(results["passed"])) |
                                (set(full_results["passed"]).intersection(results["failed"]))),
    }


def patch_results(raw, profile):
    patch = mapping(raw, "patch")
    task = identifier(patch.get("task_id"), "task_id")
    fix_tests = test_ids(patch.get("fail_to_pass"), "fail_to_pass")
    regression_tests = test_ids(patch.get("pass_to_pass"), "pass_to_pass")
    if fix_tests & regression_tests:
        raise ValueError("fail_to_pass and pass_to_pass must be disjoint")
    checks, profile_status = static_results(patch.get("static"), profile)
    full, results = read_run(mapping(patch.get("full"), "full"), "full", fix_tests | regression_tests)
    fix = split_results(fix_tests, results)
    regression = split_results(regression_tests, results)
    selected = None
    if patch.get("selected") is not None:
        selected = selected_results(patch["selected"], regression_tests, full, regression)
    return {"task_id": task, "static": checks, "static_profile": profile_status, "full": full,
            "fail_to_pass": fix, "task_fix": verdict(fix), "pass_to_pass": regression,
            "regression": verdict(regression), "selected": selected}


def ratio(numerator, denominator):
    return {"numerator": numerator, "denominator": denominator,
            "rate": numerator / denominator if denominator else None}


def total_seconds(rows):
    times = [row["seconds"] for row in rows if row["seconds"] is not None]
    return sum(times) if times else None


def test_count(rows, channel, status):
    return sum(len(row[channel][status]) for row in rows)


def selector_summary(rows):
    paired = [row for row in rows if row["selected"] is not None]
    selected = [row["selected"] for row in paired]
    timed = [row for row in paired if row["selected"]["seconds"] is not None and row["full"]["seconds"] is not None]
    total = sum(test_count(paired, "pass_to_pass", status) for status in ("passed", "failed", "unknown"))
    failed = test_count(paired, "pass_to_pass", "failed")
    return {
        "paired_patches": len(paired),
        "coverage": ratio(sum(len(row["tests"]) for row in selected), total),
        "observed_coverage": ratio(sum(test_count(selected, "results", status) for status in ("passed", "failed")), total),
        "failure_coverage": ratio(sum(len(row["reproduced_failures"]) for row in selected), failed),
        "missed_failures": sum(len(row["missed_failures"]) for row in selected),
        "patches_with_missed_failures": sum(bool(row["missed_failures"]) for row in selected),
        "disagreements": sum(len(row["disagreements"]) for row in selected),
        "timed_pairs": len(timed),
        "paired_seconds": {"selected": total_seconds(row["selected"] for row in timed),
                           "full": total_seconds(row["full"] for row in timed)},
    }


def summarize(rows, profile):
    failed = test_count(rows, "pass_to_pass", "failed")
    regressed = sum(row["regression"] == "fail" for row in rows)
    known = sum(row["regression"] != "unknown" for row in rows)
    cross_tab = {status: {result: sum(row["static_profile"] == status and row["regression"] == result for row in rows)
                          for result in TEST_STATUSES} for status in PROFILE_STATUSES}
    clean = cross_tab["clean"]
    checks = {}
    for name in profile:
        observations = [row["static"][name] for row in rows]
        checks[name] = {status: sum(row["status"] == status for row in observations) for status in CHECK_STATUSES}
        checks[name]["seconds"] = total_seconds(observations)
    return {
        "patches": len(rows),
        "task_fix": {status: sum(row["task_fix"] == status for row in rows) for status in TEST_STATUSES},
        "per_test_regression": ratio(failed, failed + test_count(rows, "pass_to_pass", "passed")),
        "unknown_regression_tests": test_count(rows, "pass_to_pass", "unknown"),
        "per_patch_regression": ratio(regressed, known),
        "unknown_regression_patches": len(rows) - known,
        "static_vs_regression": cross_tab,
        "static_clean_with_regression": ratio(clean["fail"], clean["pass"] + clean["fail"]),
        "checks": checks,
        "full_seconds": total_seconds(row["full"] for row in rows),
        "selector": selector_summary(rows),
    }


def analyze(archive):
    archive = mapping(archive, "archive")
    profile = mapping(archive.get("profile"), "profile")
    if not profile:
        raise ValueError("profile must contain at least one fixed check")
    for check, version in profile.items():
        identifier(check, "profile check")
        identifier(version, f"profile.{check}")
    patches = archive.get("patches")
    if not isinstance(patches, list):
        raise ValueError("patches: expected a list")
    rows = []
    seen = set()
    for patch in patches:
        patch_id = identifier(mapping(patch, "patch").get("patch_id"), "patch_id")
        if patch_id in seen:
            raise ValueError(f"duplicate patch ID {patch_id!r}")
        seen.add(patch_id)
        try:
            rows.append({"patch_id": patch_id, **patch_results(patch, profile)})
        except ValueError as exc:
            raise ValueError(f"{patch_id}: {exc}") from exc
    return {"profile": profile, "patches": rows, "summary": summarize(rows, profile)}


def format_rate(rate):
    percent = "n/a" if rate["rate"] is None else f"{rate['rate']:.1%}"
    return f"{rate['numerator']}/{rate['denominator']} ({percent})"


def format_seconds(value):
    return "n/a" if value is None else f"{value:g} s"


def cell(value):
    return str(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("|", "&#124;").replace("\r", " ").replace("\n", " ")


def render_markdown(report):
    summary = report["summary"]
    selector = summary["selector"]
    lines = ["# Static-check coverage on archived patches", "", "| Measure | Result |", "|---|---:|"]
    metrics = {
        "Per-test regression": format_rate(summary["per_test_regression"]),
        "Per-patch regression": format_rate(summary["per_patch_regression"]),
        "Clean static profiles with regressions": format_rate(summary["static_clean_with_regression"]),
        "Unknown regression evidence (tests / patches)": f"{summary['unknown_regression_tests']} / {summary['unknown_regression_patches']}",
        "Selected / full P2P coverage": format_rate(selector["coverage"]),
        "Observed selected / full P2P coverage": format_rate(selector["observed_coverage"]),
        "Full failures reproduced by selected run": format_rate(selector["failure_coverage"]),
        "Unselected failures (tests / patches)": f"{selector['missed_failures']} / {selector['patches_with_missed_failures']}",
        "Disagreements on tests observed in both runs": selector["disagreements"],
        "Selector pairs (total / timed)": f"{selector['paired_patches']} / {selector['timed_pairs']}",
        "Paired elapsed cost (selected / full)": " / ".join(map(format_seconds, selector["paired_seconds"].values())),
        "Full verifier elapsed cost (recorded)": format_seconds(summary["full_seconds"]),
    }
    lines.extend(f"| {label} | {value} |" for label, value in metrics.items())
    lines += ["", "| Static profile | Regression | No regression | Unknown |", "|---|---:|---:|---:|"]
    lines.extend(f"| {status} | {counts['fail']} | {counts['pass']} | {counts['unknown']} |"
                 for status, counts in summary["static_vs_regression"].items())
    lines += ["", "| Check | Profile definition | Pass | Diagnostics | Error | Not run | Recorded elapsed |",
              "|---|---|---:|---:|---:|---:|---:|"]
    for name, counts in summary["checks"].items():
        statuses = " | ".join(str(counts[status]) for status in CHECK_STATUSES)
        lines.append(f"| {cell(name)} | {cell(report['profile'][name])} | {statuses} | {format_seconds(counts['seconds'])} |")
    lines += ["", "| Patch | Task | Static profile | Task fix | Full regression | Failed P2P tests | Unselected failures | Checker notes |",
              "|---|---|---|---|---|---|---|---|"]
    for row in report["patches"]:
        selected = row["selected"]
        notes = "; ".join(f"{name}: {result['status']} {result.get('detail', '')}".strip()
                          for name, result in row["static"].items() if result["status"] != "pass")
        cells = [row["patch_id"], row["task_id"], row["static_profile"], row["task_fix"], row["regression"],
                 ", ".join(row["pass_to_pass"]["failed"]) or "—",
                 (", ".join(selected["missed_failures"]) or "—") if selected is not None else "n/a", notes or "—"]
        lines.append("| " + " | ".join(map(cell, cells)) + " |")
    return "\n".join(lines) + "\n"


def unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("JSON contains a duplicate object key")
    return result


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique_keys)


def swe_test_ids(config, field):
    value = config.get(field)
    if isinstance(value, str):
        # Release configs may encode a list as either a JSON or a Python literal.
        try:
            value = json.loads(value)
        except json.JSONDecodeError:
            try:
                value = ast.literal_eval(value)
            except (ValueError, SyntaxError) as exc:
                raise ValueError(f"{field}: invalid test-list literal") from exc
    return sorted(test_ids(value, field))


def swe_results(output, required):
    try:
        data = load_json(output)
    except FileNotFoundError:
        return {}
    rows = mapping(data, "SWE verifier output").get("tests")
    if not isinstance(rows, list):
        raise ValueError(f"{output}: expected a tests array")
    observed = {}
    for row in rows:
        row = mapping(row, "SWE verifier result")
        name = identifier(row.get("name"), "SWE verifier test name")
        if name not in required:
            continue
        status = identifier(row.get("status"), "SWE verifier test status")
        if status not in SWE_TEST_STATUSES:
            raise ValueError(f"{output}: unsupported status {status!r}")
        result = SWE_TEST_STATUSES[status]
        # Conflicting observations of one ID cannot establish its outcome.
        observed[name] = result if observed.get(name, result) == result else "unknown"
    return observed


def verifier_seconds(trial, item):
    try:
        items = (trial / "verifier" / "items.txt").read_text(encoding="utf-8").split()
        # Harbor records one verifier interval for the whole bundle.
        if len(items) != 2 or items[0] != item:
            return None
        result = load_json(trial / "result.json")
    except FileNotFoundError:
        return None
    timing = mapping(result, "trial result").get("verifier")
    if timing is None:
        return None
    timing = mapping(timing, "verifier timings")
    if timing.get("started_at") is None or timing.get("finished_at") is None:
        return None
    start, finish = (datetime.fromisoformat(identifier(timing[key], key).replace("Z", "+00:00"))
                     for key in ("started_at", "finished_at"))
    if start.utcoffset() is None or finish.utcoffset() is None:
        raise ValueError("verifier timestamps must include a timezone")
    return (finish - start).total_seconds()


def import_swe_patch(raw, profile, base):
    row = mapping(raw, "SWE archive patch")
    trial_ref = identifier(row.get("trial"), "trial")
    trial = base / trial_ref
    item = identifier(row.get("item"), "item")
    if not item.startswith("item-") or not item[5:].isascii() or not item[5:].isdecimal():
        raise ValueError("item must be a Harbor bundle slot such as item-1")
    if not trial.is_dir():
        raise ValueError(f"trial directory does not exist: {trial}")
    config = mapping(load_json(base / identifier(row.get("config"), "config")), "SWE config")
    fix, regression = (swe_test_ids(config, field) for field in ("fail_to_pass", "pass_to_pass"))
    output = Path("verifier") / f"{item}-files" / "output.json"
    recorded = mapping(row.get("static", {}), "static")
    static = {name: {"status": "not_run", "detail": "no archived checker result"} for name in profile}
    static.update(recorded)
    return {"patch_id": row.get("patch_id"), "task_id": row.get("task_id"),
            "fail_to_pass": fix, "pass_to_pass": regression, "static": static,
            "full": {"source": str(Path(trial_ref) / output), "seconds": verifier_seconds(trial, item),
                     "results": swe_results(trial / output, set(fix) | set(regression))},
            "selected": row.get("selected")}


def import_swe_archive(index, base):
    index = mapping(index, "SWE archive index")
    profile = mapping(index.get("profile"), "profile")
    rows = index.get("patches")
    if not isinstance(rows, list):
        raise ValueError("patches: expected a list")
    return {"profile": profile, "patches": [import_swe_patch(row, profile, base) for row in rows]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help="normalized JSON manifest of archived patch evidence")
    parser.add_argument("--swe-archive", action="store_true", help="read a SWE-Bench Pro V2 Harbor archive index")
    parser.add_argument("--manifest", type=Path, help="also write the normalized archive manifest")
    parser.add_argument("--json", type=Path, required=True, help="output JSON report")
    parser.add_argument("--markdown", type=Path, required=True, help="output Markdown report")
    args = parser.parse_args()
    try:
        paths = [path.resolve() for path in (args.archive, args.json, args.markdown, args.manifest) if path is not None]
        if len(set(paths)) != len(paths):
            raise ValueError("archive and output paths must be distinct")
        archive = load_json(args.archive)
        if args.swe_archive:
            archive = import_swe_archive(archive, args.archive.parent)
        report = analyze(archive)
        if args.manifest is not None:
            args.manifest.write_text(json.dumps(archive, indent=2) + "\n", encoding="utf-8")
        args.json.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        args.markdown.write_text(render_markdown(report), encoding="utf-8")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
