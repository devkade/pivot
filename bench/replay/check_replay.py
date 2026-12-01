#!/usr/bin/env python3
"""Audit archived fail-first checks against independently labeled workspaces."""
import argparse
from collections import Counter
from dataclasses import asdict, dataclass
import hashlib
import html
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import tempfile


ROLES = {"base", "correct", "near-miss"}
AUTHORSHIP = {"builder-authored", "independently-specified"}
SCORED = {"pass", "assertion_failure"}
STATUSES = ("pass", "assertion_failure", "runner_error", "missing_artifact", "unavailable_check_version")
OUTPUT_TAIL_BYTES = 4096


@dataclass(frozen=True)
class Artifact:
    id: str
    role: str
    path: str
    label_evidence: str


@dataclass(frozen=True)
class Check:
    id: str
    file: str
    archived_file: str
    sha256: str
    command: str
    authorship: str
    assertion_exit: int


@dataclass(frozen=True)
class Result:
    status: str
    exit_code: int | None = None
    diagnostic: str = ""
    output_tail: str = ""


def require_text(record, field):
    value = record.get(field)
    if not isinstance(value, str) or not value.strip() or "\0" in value:
        raise ValueError(f"{field} must be nonempty text without NUL")
    return value


def parse_artifact(record):
    artifact = Artifact(*(require_text(record, field) for field in ("id", "role", "path", "label_evidence")))
    if artifact.role not in ROLES:
        raise ValueError(f"{artifact.id}: role must be base, correct, or near-miss")
    return artifact


def parse_check(record):
    fields = ("id", "file", "archived_file", "sha256", "command", "authorship")
    exit_code = record.get("assertion_exit")
    if type(exit_code) is not int or not 1 <= exit_code < 126:
        raise ValueError("assertion_exit must be an integer from 1 through 125")
    check = Check(*(require_text(record, field) for field in fields), exit_code)
    if check.authorship not in AUTHORSHIP:
        raise ValueError(f"{check.id}: invalid authorship")
    if not re.fullmatch(r"[a-f0-9]{64}", check.sha256):
        raise ValueError(f"{check.id}: sha256 must be 64 lowercase hexadecimal digits")
    file = Path(check.file)
    if file == Path(".") or file.is_absolute() or ".." in file.parts:
        raise ValueError(f"{check.id}: file must be a relative path inside the workspace")
    return check


def parse_records(manifest, key, parse):
    records = manifest.get(key)
    if not isinstance(records, list) or not records or any(not isinstance(row, dict) for row in records):
        raise ValueError(f"{key} must be a nonempty list of objects")
    values = [parse(row) for row in records]
    if len({value.id for value in values}) != len(values):
        raise ValueError(f"{key} IDs must be unique")
    return values


def load_manifest(path):
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict):
        raise ValueError("manifest must be an object")
    artifacts = parse_records(manifest, "artifacts", parse_artifact)
    roles = Counter(artifact.role for artifact in artifacts)
    if set(roles) != ROLES or roles["base"] != 1:
        raise ValueError("need one base, at least one correct artifact and at least one near-miss")
    return artifacts, parse_records(manifest, "checks", parse_check)


def archived_version(check, root):
    path = root / check.archived_file
    if not path.is_file():
        return None, Result("unavailable_check_version", diagnostic="archived check file missing or not a regular file")
    with path.open("rb") as stream:
        version = stream.read()
        executable = os.fstat(stream.fileno()).st_mode & stat.S_IXUSR
    if hashlib.sha256(version).hexdigest() != check.sha256:
        return None, Result("unavailable_check_version", diagnostic="archived check hash differs from recorded SHA-256")
    return (version, executable), None


def copy_workspace(source, workspace):
    def inspect(directory, names):
        for name in names:
            link = Path(directory) / name
            if link.is_symlink() and (os.path.isabs(os.readlink(link)) or not link.resolve().is_relative_to(source)):
                raise ValueError(f"workspace has a symlink pointing outside the copy: {link.relative_to(source)}")
        return ()

    shutil.copytree(source, workspace, symlinks=True, ignore=inspect)


def stage_version(workspace, file, version):
    target = workspace / file
    if not target.parent.resolve().is_relative_to(workspace):
        raise ValueError("check path leaves the scratch workspace")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.unlink(missing_ok=True)
    content, executable = version
    target.write_bytes(content)
    target.chmod(0o600 | executable)


def run_command(command, assertion_exit, scratch, workspace, timeout):
    env = {"PATH": os.defpath, "HOME": str(scratch), "TMPDIR": str(scratch), "LC_ALL": "C"}
    with tempfile.TemporaryFile(dir=scratch) as output:
        with subprocess.Popen(
            ["/bin/bash", "-c", command], cwd=workspace, env=env, stdin=subprocess.DEVNULL,
            stdout=output, stderr=subprocess.STDOUT, start_new_session=True,
        ) as process:
            timed_out = False
            try:
                process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                timed_out = True
            finally:
                try:
                    os.killpg(process.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
        length = output.seek(0, os.SEEK_END)
        output.seek(max(0, length - OUTPUT_TAIL_BYTES))
        tail = output.read(OUTPUT_TAIL_BYTES).decode("utf-8", errors="replace")
    if timed_out:
        return Result("runner_error", diagnostic=f"check timed out after {timeout} seconds", output_tail=tail)
    if process.returncode == 0:
        return Result("pass", 0, output_tail=tail)
    if process.returncode == assertion_exit:
        return Result("assertion_failure", process.returncode, output_tail=tail)
    return Result("runner_error", process.returncode, "unexpected command exit", tail)


def replay(check, source, version, timeout):
    try:
        if not stat.S_ISDIR(source.stat().st_mode):
            return Result("missing_artifact", diagnostic="saved workspace path is not a directory")
    except (FileNotFoundError, NotADirectoryError):
        return Result("missing_artifact", diagnostic="saved workspace directory not found")
    except OSError as error:
        return Result("runner_error", diagnostic=str(error))
    try:
        with tempfile.TemporaryDirectory(prefix="check-replay-") as tmp:
            scratch = Path(tmp).resolve()
            workspace = scratch / "work"
            copy_workspace(source.resolve(), workspace)
            stage_version(workspace, check.file, version)
            return run_command(check.command, check.assertion_exit, scratch, workspace, timeout)
    except (OSError, RuntimeError, ValueError) as error:
        return Result("runner_error", diagnostic=str(error))


def finding(role, status):
    if role == "near-miss" and status == "pass":
        return "false_accept"
    if role == "correct" and status == "assertion_failure":
        return "false_reject"
    return None


def fail_to_pass(replays):
    base = next(row["status"] for row in replays if row["role"] == "base")
    correct = {row["status"] for row in replays if row["role"] == "correct"}
    if base == "pass" or correct == {"assertion_failure"}:
        return False
    if base == "assertion_failure" and "pass" in correct:
        return True
    return None


def replay_check(check, artifacts, root, timeout):
    try:
        version, unavailable = archived_version(check, root)
    except OSError as error:
        version, unavailable = None, Result("unavailable_check_version", diagnostic=str(error))
    replays = []
    for artifact in artifacts:
        result = unavailable or replay(check, root / artifact.path, version, timeout)
        replays.append({**asdict(artifact), **asdict(result), "finding": finding(artifact.role, result.status)})
    return {**asdict(check), "fail_to_pass": fail_to_pass(replays), "replays": replays}


def error_count(replays, role, error):
    return {
        "count": sum(row["finding"] == error for row in replays),
        "scored": sum(row["role"] == role and row["status"] in SCORED for row in replays),
    }


def audit(artifacts, checks, root, timeout):
    rows = [replay_check(check, artifacts, root, timeout) for check in checks]
    replays = [row for check in rows for row in check["replays"]]
    statuses = Counter(row["status"] for row in replays)
    return {
        "coverage": {"planned": len(replays), "scored": sum(statuses[s] for s in SCORED),
                     **{s: statuses[s] for s in STATUSES}},
        "false_accept": error_count(replays, "near-miss", "false_accept"),
        "false_reject": error_count(replays, "correct", "false_reject"),
        "checks": rows,
    }


def cell(text):
    return html.escape(" ".join(text.splitlines())).replace("|", "&#124;").replace("`", "&#96;")


def markdown(report):
    coverage = report["coverage"]
    accepts, rejects = report["false_accept"], report["false_reject"]
    lines = [
        "# Archived check replay", "",
        f"- Replay coverage: {coverage['scored']} / {coverage['planned']} check–artifact pairs",
        f"- False accepts: {accepts['count']} / {accepts['scored']} scored near misses",
        f"- False rejects: {rejects['count']} / {rejects['scored']} scored correct artifacts",
        "- Unscored: " + ", ".join(f"{coverage[s]} {s.replace('_', ' ')}" for s in STATUSES if s not in SCORED),
        "", "| Check | Authorship | Fail-to-pass | Artifact | Role | Result | Finding |",
        "| --- | --- | --- | --- | --- | --- | --- |",
    ]
    for check in report["checks"]:
        ftp = {True: "yes", False: "no", None: "unscored"}[check["fail_to_pass"]]
        for row in check["replays"]:
            parts = (check["id"], check["authorship"], ftp, row["id"], row["role"],
                     row["status"].replace("_", " "), (row["finding"] or "").replace("_", " "))
            lines.append("| " + " | ".join(map(cell, parts)) + " |")
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--trusted", action="store_true", help="confirm the commands and workspaces are safe to run locally")
    parser.add_argument("--timeout", type=int, default=60, help="seconds per command (default: %(default)s)")
    parser.add_argument("--json", required=True, type=Path, help="new JSON report path")
    parser.add_argument("--markdown", required=True, type=Path, help="new Markdown report path")
    args = parser.parse_args()
    if not args.trusted:
        parser.error("--trusted is required; a scratch copy is not a security sandbox")
    if args.timeout < 1:
        parser.error("--timeout must be positive")
    if args.json.resolve() == args.markdown.resolve() or args.json.exists() or args.markdown.exists():
        parser.error("reports must have distinct paths that do not already exist")
    try:
        artifacts, checks = load_manifest(args.manifest)
        report = audit(artifacts, checks, args.manifest.resolve().parent, args.timeout)
        with args.json.open("x", encoding="utf-8") as output:
            json.dump(report, output, indent=2)
            output.write("\n")
        with args.markdown.open("x", encoding="utf-8") as output:
            output.write(markdown(report))
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
