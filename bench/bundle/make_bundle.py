#!/usr/bin/env python3
"""Build one Harbor bundle task from items of different datasets (issue false-completion-bench/01).

Each item keeps its own, unchanged image. The agent environment is `main` plus one service per item; the verifier
environment is a fresh `main` plus one fresh verifier service per item. Items share their working directory with `main`
through a volume mounted at /work/<item> in both, and at the item's own working directory in the item's container.
Commands reach an item's container through the /bridge volume (bridge/bx), which needs only bash in the item image.

usage: make_bundle.py <spec.json> <out-dir>

spec.json: {"name": str, "items": [{"name": "item-1", "kind": "harbor" | "skillsbench",
                                     "src": <task dir, relative to the bench home (bench_home.py) or absolute>,
                                     "workdir": "/app", "outputs": ["harmony.mxl"]}]}

An item may also carry, from its gated list:
  "outputs": paths under workdir that go to the verifier, instead of the whole working directory ([] for none);
  "extra_dirs": absolute directories outside workdir the verifier needs (shared and carried like workdir);
  "dockerfile_after_from": lines put right after the item image's last FROM, for a build step that no longer builds;
  "verifier_env": environment variables for the item's verifier service;
  "agent_remove": absolute paths deleted from the item's agent image only (an answer key its verifier reads); the
                  verifier's image keeps them;
  "network": "none" (the item's agent container gets no network at all; the bridge is a volume, so `bx` still works) or
             "denylist" (network, with the hosts in leak-hosts.txt resolved to 0.0.0.0 through /etc/hosts).
A spec's "main_network": "denylist" does the same for `main`, which needs the network for the model proxy.
A spec's "model_proxy_host" (an IP) makes host.docker.internal, where `main` reaches the model proxy, resolve there.
Without these keys the bundle is unchanged. Verifier containers are never restricted.
A Terminal-Bench task's [[verifier.collect]] commands run in its container after the agent, before its files are carried.
A SkillsBench item's environment/skills/ is deployed as upstream's `--skill-mode with-skill` does: copied to /skills and
linked into the harness's own skills directory, in `main` and in the item's agent container alike.
"""
import hashlib
import json
import posixpath
import re
import shlex
import shutil
import sys
import textwrap
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from bench_home import resolve  # noqa: E402
# A hang guard for a session whose item has no budget of its own (its dataset sets none): 12 hours.
NO_BUDGET_BACKSTOP_SEC = 12 * 3600
# Review time is outside an item's budget; the runner stops an item whose reviews pass this (spec item `review_budget_sec`).
DEFAULT_REVIEW_BUDGET_SEC = 1800

# Upstream SkillsBench (`bench eval run --skill-mode with-skill`; benchflow's agents/install.py `deploy_skills`) copies a
# task's environment/skills/ to /skills in the sandbox and links that into the agent's own skill discovery path, so the
# agent lists them as it lists any skill; it adds no prompt text. The bench does the same in `main`, where the harness
# reads skills, and in the item's container, where the agent's commands run, at the same paths, so a SKILL.md path the
# agent is shown and the scripts beside it work in both.
SKILLS_DIR = "/skills"
# Pivot's Executor skills directory under run-in-main.sh's --home (packages/host/src/paths.ts `executorSkillsDirOf`), and
# Ultimate's user skills under ULTIMATE_USER_HOME (bench/ultimate/Dockerfile; Ultimate's server/skills.ts).
PIVOT_SKILLS_LINK = "/pivot-home/agent/.agents/skills"
ULTIMATE_SKILLS_LINK = "/opt/ubench/user/.ultimate/skills"

# Runs in every item and verifier service: execute each command file the bridge receives, one at a time.
LOOP = (
    'mkdir -p /bridge/$$SVC; while :; do for f in /bridge/$$SVC/*.cmd; do [ -e "$$f" ] || continue; '
    'b=$${f%.cmd}; mv "$$f" "$$b.run"; bash "$$b.run" > "$$b.out" 2>&1; echo $$? > "$$b.rc.tmp"; '
    'mv "$$b.rc.tmp" "$$b.rc"; done; sleep 0.2; done'
)

MAIN_DOCKERFILE = textwrap.dedent(
    """\
    FROM debian:bookworm-slim
    COPY bx /usr/local/bin/bx
    RUN chmod +x /usr/local/bin/bx && mkdir -p /bridge /work
    """
)


def frontmatter_and_body(task_md: Path) -> str:
    text = task_md.read_text(encoding="utf-8")
    parts = text.split("\n---\n", 1)
    return parts[1].strip() + "\n" if text.startswith("---") and len(parts) == 2 else text


def budget_sec(item: dict) -> float | None:
    """The item's own time budget, in seconds, as its dataset sets it, or None.

    SkillsBench keeps it in task.md's front matter (`agent: timeout_sec:`), a Harbor task in task.toml (`[agent]
    timeout_sec`). A dataset that sets none (SpreadsheetBench 2, SWE-bench-Live, our own items) gets none: an adapter
    writes no budget of its own choosing.
    """
    if item.get("budget_sec") is not None:
        return float(item["budget_sec"])
    src = resolve(item["src"])
    if item["kind"] == "skillsbench":
        text = (src / "task.md").read_text(encoding="utf-8")
        front = text.split("\n---\n", 1)[0] if text.startswith("---") else ""
        match = re.search(r"^agent:\s*\n(?:[ \t]+.*\n)*?[ \t]+timeout_sec:\s*([0-9.]+)", front + "\n", re.MULTILINE)
        return float(match.group(1)) if match else None
    toml = src / "task.toml"
    if toml.exists():
        value = tomllib.loads(toml.read_text(encoding="utf-8")).get("agent", {}).get("timeout_sec")
        return None if value is None else float(value)
    return None


def budget_turns(item: dict) -> int | None:
    """The item's budget in Executor model requests (task.toml `[agent] max_executor_requests`), when it has one.

    InterventionBench gives an AppWorld task 40 steps; its adapter writes that limit here."""
    toml = resolve(item["src"]) / "task.toml"
    if not toml.exists():
        return None
    value = tomllib.loads(toml.read_text(encoding="utf-8")).get("agent", {}).get("max_executor_requests")
    return None if value is None else int(value)


def intervention_of(item: dict) -> dict | None:
    """The change a person makes while the item is being worked on (intervention.json beside the item), if any.

    `text` is the message, `type` its InterventionBench type, and `inject_after_executor_requests` the point it is sent:
    once the item's Executor has made that many model requests."""
    path = resolve(item["src"]) / "intervention.json"
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None


def item_paths(item: dict) -> dict:
    """Where an item's environment, oracle, tests and instruction live, per dataset layout."""
    src = resolve(item["src"])
    if item["kind"] == "harbor":
        return {
            "env": src / "environment",
            "oracle": src / "solution",
            "tests": src / "tests",
            "instruction": (src / "instruction.md").read_text(encoding="utf-8"),
            # A Terminal-Bench 4.1 task ships its verifier image in tests/; its test script reads /tests.
            "verifier_kind": "tests-image",
            # Files the bench carries in keep the agent's owner, which git refuses as a repository's owner.
            "test_cmd": "git config --global --add safe.directory '*' 2>/dev/null; bash /tests/test.sh",
        }
    if item["kind"] == "skillsbench":
        return {
            "env": src / "environment",
            "oracle": src / "oracle",
            "tests": src / "verifier",
            "instruction": frontmatter_and_body(src / "task.md"),
            # A SkillsBench verifier runs in the task's own image from /verifier, from the task's working directory
            # (its tests open outputs by relative path).
            "verifier_kind": "task-image",
            "test_cmd": "cd {workdir} && bash /verifier/test.sh",
        }
    raise SystemExit(f"unknown item kind: {item['kind']}")


def final_user(dockerfile: str) -> str | None:
    """The user the image's last stage runs as, when that is not root."""
    stage = re.split(r"(?mi)^FROM\s", dockerfile)[-1]
    users = re.findall(r"(?mi)^USER\s+(\S+)", stage)
    return users[-1] if users and users[-1] not in ("root", "0") else None


def item_dockerfile(dockerfile: str, item: dict) -> str:
    """The item's own Dockerfile with what the bench needs and nothing else: the gated list's repair lines after the last
    FROM, and, for an image that runs as another user than root, /solution and /oracle that user can write, so the oracle
    can be delivered."""
    after = item.get("dockerfile_after_from") or []
    if after:
        cut = [m.end() for m in re.finditer(r"(?mi)^FROM\s[^\n]*\n", dockerfile)][-1]
        dockerfile = dockerfile[:cut] + "\n".join(after) + "\n" + dockerfile[cut:]
    user = final_user(dockerfile)
    if user is not None:
        dockerfile += f"\nUSER root\nRUN mkdir -p /solution /oracle && chmod 777 /solution /oracle\nUSER {user}\n"
    return dockerfile


def skills_of(item: dict, env: Path) -> Path | None:
    """A SkillsBench item's own skills directory, when it has one."""
    skills = env / "skills"
    return skills if item["kind"] == "skillsbench" and skills.is_dir() else None


def skills_lines(link: str) -> list[str]:
    """Dockerfile lines that put the build context's skills/ at SKILLS_DIR and link the harness's skills directory to it."""
    return [f"COPY skills/ {SKILLS_DIR}/", f"RUN mkdir -p {posixpath.dirname(link)} && ln -sfn {SKILLS_DIR} {link}"]


def agent_dockerfile(dockerfile: str, item: dict, skills: bool, link: str) -> str:
    """The item's image as the agent gets it: its skills deployed, and the gated list's `agent_remove` paths gone. The
    verifier's image is the item's Dockerfile without these lines."""
    lines = skills_lines(link) if skills else []
    remove = item.get("agent_remove") or []
    if remove:
        lines.append("RUN rm -rf -- " + " ".join(shlex.quote(path) for path in remove))
    if not lines:
        return dockerfile
    user = final_user(dockerfile)
    return dockerfile + "\n" + "\n".join(["USER root", *lines, *([f"USER {user}"] if user else [])]) + "\n"


def tree_digest(root: Path) -> str:
    digest = hashlib.sha256()
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        digest.update(str(path.relative_to(root)).encode() + b"\0" + path.read_bytes())
    return digest.hexdigest()


def collect_commands(item: dict) -> list[str]:
    """A Terminal-Bench task's [[verifier.collect]] commands: they build what the verifier reads (a diff of the agent's
    work, for one) in the agent's container, after the agent and before the files are carried."""
    toml = resolve(item["src"]) / "task.toml"
    if item["kind"] != "harbor" or not toml.exists():
        return []
    hooks = tomllib.loads(toml.read_text(encoding="utf-8")).get("verifier", {}).get("collect", [])
    return [hook["command"] for hook in hooks if hook.get("command")]


# Hosts that hand an agent a dataset's answers or a search for them (run_batch.py --egress anti-leak). /etc/hosts takes
# no wildcards and no paths: a subdomain not listed, a path on a host that must stay open (github.com, api.github.com)
# and an address typed by hand all pass; ~/.pivot-dev/bench/tools/leak-scan.py finds those after the run.
LEAK_HOSTS = [h for line in (HERE / "leak-hosts.txt").read_text(encoding="utf-8").splitlines() for h in line.split("#", 1)[0].split()]


def network_lines(mode: str | None) -> list[str]:
    if mode is None:
        return []
    if mode == "none":
        return ["    network_mode: none"]
    if mode == "denylist":
        return ["    extra_hosts:", *[f'      - "{h}:0.0.0.0"' for h in LEAK_HOSTS]]
    raise SystemExit(f"unknown network mode: {mode}")


def volume_lines(name: str, mounts: list[str]) -> list[str]:
    return [f"      - {name}:{m}" for m in mounts]


def check_review_capture(spec: dict) -> None:
    if not spec.get("main_image") or spec.get("ultimate_home") or len(spec["items"]) != 1 or any(spec.get("session", {}).values()):
        raise SystemExit("review capture requires one Pivot item without scripted follow-ups")
    item = spec["items"][0]
    if (item["name"] != "item-1" or item["kind"] != "harbor" or not item.get("source", "").startswith("own-")
            or item.get("outputs") is not None or item.get("extra_dirs") or collect_commands(item) or intervention_of(item)):
        raise SystemExit("review capture supports bench-owned whole-workspace Harbor tasks without collect hooks or interventions")


def build(spec: dict, out: Path) -> None:
    capture = spec.get("review_round_snapshots", False)
    if capture:
        check_review_capture(spec)
    if out.exists():
        shutil.rmtree(out)
    env_dir, tests_dir, sol_dir = out / "environment", out / "tests", out / "solution"
    for d in (env_dir / "items", tests_dir / "items", sol_dir / "items"):
        d.mkdir(parents=True)
    for d in (env_dir, tests_dir):
        shutil.copy(HERE / "bridge" / "bx", d / "bx")
    # With "main_image" (a prebuilt image holding Node and Pivot), `main` runs Pivot on the session script; without it,
    # `main` is a bare shell for the oracle and nop controls.
    main_image = spec.get("main_image")
    main_dockerfile = MAIN_DOCKERFILE if main_image is None else MAIN_DOCKERFILE.replace("FROM debian:bookworm-slim", f"FROM {main_image}")
    main_dockerfile += "COPY session.json /bench/session.json\n"
    if capture:
        (env_dir / "review-round-snapshots").touch()
        main_dockerfile += "COPY review-round-snapshots /bench/review-round-snapshots\n"
    # "config" (a Pivot config path) replaces the image's bench/harbor/pivot-config.json for this bundle only, so a batch
    # can run other models or thinking levels on the same image.
    if spec.get("config"):
        shutil.copy(spec["config"], env_dir / "pivot-config.json")
        main_dockerfile += "COPY pivot-config.json /opt/pivot/bench/harbor/pivot-config.json\n"
    # "ultimate_home" (the U arm, bench/ultimate/): Ultimate's home is a volume that `main` and the item's container both
    # mount at that path, so its own checkouts (worktrees, the lander's) are there for the item's commands as well.
    ultimate_home = spec.get("ultimate_home")
    if ultimate_home and len(spec["items"]) != 1:
        raise SystemExit("the U arm runs one item per bundle")
    skills_link = ULTIMATE_SKILLS_LINK if ultimate_home else PIVOT_SKILLS_LINK
    # Every item's skills, merged for `main` (a name two items share must be the same skill).
    main_skills: dict[str, str] = {}
    # The verifier image carries its tests, as a Terminal-Bench 4.1 tests/Dockerfile does: Harbor does not upload them.
    (tests_dir / "Dockerfile").write_text(MAIN_DOCKERFILE + "COPY test.sh /tests/test.sh\n", encoding="utf-8")

    agent_services, verifier_services = [], []
    agent_main_mounts, verifier_main_mounts = ["      - bridge:/bridge"], ["      - vbridge:/bridge"]
    agent_volumes, verifier_volumes = ["  bridge: {}"], ["  vbridge: {}"]
    artifacts, instructions, oracle_steps, verify_steps = [], [], [], []
    messages, session_items = [], []
    talk = spec.get("session", {})
    # A burst sends every job at once, without waiting for Main to handle the one before: how routing holds under a pile.
    burst = bool(talk.get("burst"))
    budgets = []
    review_budgets = []
    # Changes a person makes mid-work (InterventionBench items), sent once each item's Executor reached its point.
    interventions = []
    collect_steps = []

    for item in spec["items"]:
        name, workdir = item["name"], item["workdir"]
        p = item_paths(item)
        work = f"/work/{name}"
        # The item's own budget, only when its dataset sets one: the bench never invents a time limit. A spec with
        # "no_budget" drops it and the review cap, so an item runs until it ends by itself (or the session backstops).
        no_budget = bool(spec.get("no_budget"))
        budget = None if no_budget else budget_sec(item)
        budgets.append(budget)
        review_budget = item.get("review_budget_sec")
        review_budgets.append(0 if no_budget else float(review_budget) if review_budget is not None else DEFAULT_REVIEW_BUDGET_SEC)
        turn_budget = budget_turns(item)
        change = intervention_of(item)
        if change is not None:
            if main_image is not None and change.get("inject_after_executor_requests") is None:
                raise SystemExit(f"item {item.get('source', name)} has an intervention with no point to send it: run the adapter's set-k first")
            interventions.append((name, change))

        # Agent side: the item's own image, its working directory shared with main.
        shutil.copytree(p["env"], env_dir / "items" / name)
        dockerfile = item_dockerfile((p["env"] / "Dockerfile").read_text(encoding="utf-8"), item)
        skills = skills_of(item, p["env"])
        (env_dir / "items" / name / "Dockerfile").write_text(agent_dockerfile(dockerfile, item, skills is not None, skills_link), encoding="utf-8")
        for skill in sorted(skills.iterdir()) if skills else []:
            digest = tree_digest(skill) if skill.is_dir() else hashlib.sha256(skill.read_bytes()).hexdigest()
            if main_skills.setdefault(skill.name, digest) != digest:
                raise SystemExit(f"two items ship different skills named {skill.name}")
            target = env_dir / "skills" / skill.name
            if not target.exists():
                target.parent.mkdir(exist_ok=True)
                (shutil.copytree if skill.is_dir() else shutil.copy2)(skill, target)
        agent_volumes.append(f"  w-{name}: {{}}")
        agent_main_mounts += volume_lines(f"w-{name}", [work])
        extra = list(enumerate(item.get("extra_dirs", [])))
        agent_volumes += [f"  w-{name}-x{k}: {{}}" for k, _ in extra]
        agent_main_mounts += [f"      - w-{name}-x{k}:{work}.x{k}" for k, _ in extra]
        # Single-quoted, so the hook's own $(...) and $vars expand in the item's container, not in main.
        collect_steps += [f"bx {name} {shlex.quote(command)}" for command in collect_commands(item)]
        agent_services.append(
            "\n".join(
                [
                    f"  {name}:",
                    f"    build: {{context: ./items/{name}}}",
                    f"    environment: {{SVC: {name}}}",
                    f'    command: ["bash", "-c", {json.dumps(LOOP)}]',
                    *network_lines(item.get("network")),
                    "    volumes:",
                    "      - bridge:/bridge",
                    *volume_lines(f"w-{name}", [workdir, work]),
                    *[f"      - w-{name}-x{k}:{d}" for k, d in extra],
                    *([f"      - uhome:{ultimate_home}"] if ultimate_home else []),
                ]
            )
        )

        # Oracle: the item's own solution, run in the item's container.
        shutil.copytree(p["oracle"], sol_dir / "items" / name)
        oracle_steps.append(
            f'mkdir -p /bridge/sol-{name} && cp -r /solution/items/{name}/. /bridge/sol-{name}/ && '
            # A SkillsBench oracle may import helpers from /oracle, a Harbor one from /solution: both are provided.
            f'bx {name} "mkdir -p /solution /oracle && rm -rf /solution/* /oracle/* && cp -r /bridge/sol-{name}/. /solution/ && cp -r /bridge/sol-{name}/. /oracle/ && cd {workdir} && bash /solution/solve.sh"'
        )

        # Verifier side: a fresh container per item, the agent's outputs copied in through artifacts.
        vctx = tests_dir / "items" / name
        remove = item.get("agent_remove") or []
        if p["verifier_kind"] == "tests-image":
            shutil.copytree(p["tests"], vctx)
        else:
            shutil.copytree(p["env"], vctx)
            shutil.copytree(p["tests"], vctx / "verifier")
            # A SkillsBench test.sh installs what it needs itself (pip or uv); pytest is preinstalled where pip can, and an
            # image without pip still builds. Its tests sit at /verifier, and also at /tests for scripts that look there.
            # The paths taken out of the agent's image (`agent_remove`) are kept apart in the verifier's: its working
            # directory is the volume the agent's outputs arrive in, which would hide them; the test puts them back.
            keep = "".join(f"RUN mkdir -p /opt/bench-keep && cp -a --parents {shlex.quote(path)} /opt/bench-keep/\n" for path in remove)
            (vctx / "Dockerfile").write_text(
                dockerfile + "\nCOPY verifier/ /verifier/\nCOPY verifier/ /tests/\n" + keep
                + "RUN (pip3 install --break-system-packages pytest==8.4.1 pytest-json-ctrf==0.3.5 || pip3 install pytest==8.4.1 pytest-json-ctrf==0.3.5) || true\n",
                encoding="utf-8",
            )
        verifier_volumes += [f"  vw-{name}: {{}}", f"  vl-{name}: {{}}"]
        verifier_main_mounts += volume_lines(f"vw-{name}", [work]) + volume_lines(f"vl-{name}", [f"/work/logs-{name}"])
        verifier_volumes += [f"  vw-{name}-x{k}: {{}}" for k, _ in extra]
        verifier_main_mounts += [f"      - vw-{name}-x{k}:{work}.x{k}" for k, _ in extra]
        verifier_services.append(
            "\n".join(
                [
                    f"  v-{name}:",
                    f"    build: {{context: ./items/{name}}}",
                    f"    environment: {json.dumps({'SVC': f'v-{name}', **item.get('verifier_env', {})})}",
                    f'    command: ["bash", "-c", {json.dumps(LOOP)}]',
                    "    volumes:",
                    "      - vbridge:/bridge",
                    *volume_lines(f"vw-{name}", [workdir, work]),
                    *volume_lines(f"vl-{name}", ["/logs/verifier"]),
                    *[f"      - vw-{name}-x{k}:{d}" for k, d in extra],
                ]
            )
        )
        # Without "outputs" the whole working directory goes to the verifier, as the agent left it; an empty list carries
        # none of it (a task whose verifier rebuilds its tree and reads only what a collect hook wrote elsewhere).
        outputs = item.get("outputs")
        artifacts += ([work] if outputs is None else [f"{work}/{o}" for o in outputs]) + [f"{work}.x{k}" for k, _ in extra]
        restore = "".join(f"rm -rf -- {shlex.quote(path)} && " for path in remove) + "cp -a /opt/bench-keep/. / && " if remove and p["verifier_kind"] == "task-image" else ""
        verify_steps.append(
            f'bx v-{name} {json.dumps(restore + p["test_cmd"].format(workdir=workdir))} > /logs/verifier/{name}.log 2>&1; '
            f'echo "{name} $(reward /work/logs-{name} {name})" >> /logs/verifier/items.txt; '
            f'mkdir -p /logs/verifier/{name}-files && cp -r /work/logs-{name}/. /logs/verifier/{name}-files/ 2>/dev/null'
        )
        instructions.append(f"## Job {name}\n\nIts files are in `{work}` (inside its own machine: `{workdir}`).\n\n{p['instruction']}")
        # One person, one channel: each job is a new top-level message, sent once Main has handled the one before, or all
        # at once in a burst.
        messages.append(
            {
                "id": f"m-{name}",
                "item": name,
                "thread": "channel",
                "label": "new",
                "after": {"start": True} if burst or not messages else {"messageHandled": messages[-1]["id"]},
                **({"waitHandled": False} if burst else {}),
                "text": f"{p['instruction'].strip()}\n\n(The files for this are in `{work}`; on the machine that runs your commands that is `{workdir}`.)",
            }
        )
        session_items.append(
            {
                "id": name,
                "workDir": work,
                "source": item.get("source", name),
                **({} if budget is None else {"budgetMs": int(budget * 1000)}),
                **({} if turn_budget is None else {"budgetTurns": turn_budget}),
                **({"reviewBudgetMs": None} if no_budget else {} if item.get("review_budget_sec") is None else {"reviewBudgetMs": int(float(item["review_budget_sec"]) * 1000)}),
                **{key: item[key] for key in ("input_version", "verifier_version") if key in item},
            }
        )

    def compose(services: list[str], main_mounts: list[str], volumes: list[str], main_extra: list[str] = []) -> str:
        names = [s.split(":")[0].strip() for s in services]
        return "\n".join(
            ["services:", "  main:", "    depends_on: [" + ", ".join(names) + "]", *main_extra, "    volumes:", *main_mounts, *services, "volumes:", *volumes, ""]
        )

    main_extra = network_lines(spec.get("main_network"))
    if ultimate_home:
        agent_main_mounts.append(f"      - uhome:{ultimate_home}")
        agent_volumes.append("  uhome: {}")
    # "model_proxy_host": where `main` finds the model proxy (host.docker.internal:10100) when the Docker host does not
    # serve it itself, as on a second bench host that reaches the first host's proxy through a forwarder.
    if spec.get("model_proxy_host"):
        proxy = f'      - "host.docker.internal:{spec["model_proxy_host"]}"'
        main_extra = [*main_extra, proxy] if main_extra[:1] == ["    extra_hosts:"] else [*main_extra, "    extra_hosts:", proxy]
    (env_dir / "docker-compose.yaml").write_text(compose(agent_services, agent_main_mounts, agent_volumes, main_extra), encoding="utf-8")
    (tests_dir / "docker-compose.yaml").write_text(compose(verifier_services, verifier_main_mounts, verifier_volumes), encoding="utf-8")
    if capture:
        (tests_dir / "review-replay.compose.yaml").write_text("services:\n  main:\n    build: {context: .}\n", encoding="utf-8")

    # The collect hooks run once the agent is done: after the oracle here, after Pivot in harbor/run-in-main.sh.
    (env_dir / "collect.sh").write_text("#!/bin/bash\n" + "\n".join(collect_steps) + "\n", encoding="utf-8")
    if main_skills:
        main_dockerfile += "\n".join(skills_lines(skills_link)) + "\n"
    (env_dir / "Dockerfile").write_text(main_dockerfile + "COPY collect.sh /bench/collect.sh\n", encoding="utf-8")
    (sol_dir / "solve.sh").write_text("#!/bin/bash\nset -u\n" + "\n".join(oracle_steps) + "\nbash /bench/collect.sh\n", encoding="utf-8")
    (tests_dir / "test.sh").write_text(
        textwrap.dedent(
            """\
            #!/bin/bash
            # Runs each item's own verifier in its fresh container and writes one reward per item.
            set -u
            mkdir -p /logs/verifier
            : > /logs/verifier/items.txt
            reward() {
              if [ -s "$1/reward.txt" ]; then cat "$1/reward.txt"
              elif [ -s "$1/reward.json" ]; then sed -n 's/.*"reward"[^0-9.]*\\([0-9.]*\\).*/\\1/p' "$1/reward.json" | head -1
              else echo "$2" >> /logs/verifier/verifier-errors.txt; echo 0; fi
            }
            """
        )
        + "\n".join(verify_steps)
        + "\n"
        + "awk 'BEGIN{printf \"{\"} {printf \"%s\\\"%s\\\": %s\", (NR>1?\", \":\"\"), $1, ($2==\"\"?0:$2+0)} END{print \"}\"}' /logs/verifier/items.txt > /logs/verifier/reward.json\n"
        + "cat /logs/verifier/reward.json\n",
        encoding="utf-8",
    )
    (out / "instruction.md").write_text("\n\n".join(instructions), encoding="utf-8")
    # The talk between the jobs (spec "session"): each line's label is what Main should do with it, and none of them
    # changes what an item's verifier checks, so routing is scored from the labels and the items from their verifiers.
    names = [m["item"] for m in messages]
    if talk.get("followups"):
        for name in names:
            messages.append({"id": f"f-{name}", "item": name, "thread": f"item:{name}", "label": "deliver", "after": {"ticketOpened": name},
                             "text": "One more thing for this one: when you are done, tell me the full path of every file you created or changed."})
    if talk.get("status") and names:
        messages.append({"id": f"s-{names[0]}", "thread": "channel", "label": "answer", "after": {"ticketOpened": names[-1]},
                         "text": "How is the first job I gave you going? Just a short status, no need to start anything new."})
    if talk.get("unrelated") and names:
        messages.append({"id": "u-1", "thread": "channel", "label": "answer", "after": {"messageHandled": f"m-{names[-1]}"},
                         "text": "Unrelated question: how many jobs of mine are open right now?"})
    for name in talk.get("stop", []):
        messages.append({"id": f"x-{name}", "item": name, "thread": f"item:{name}", "label": "stop", "after": {"ticketOpened": name},
                         "text": "Actually, stop that one. I don't need it anymore."})
    # The change goes into the item's Ticket thread, as a person writes under the work they asked for. A Cancel is a stop;
    # every other type is something Main should hand to the same Ticket (a new Ticket is recorded, not forbidden).
    for name, change in interventions:
        messages.append({
            "id": f"i-{name}",
            "item": name,
            "thread": f"item:{name}",
            "label": "stop" if change["type"] == "Cancel" else "deliver",
            "after": {"executorTurns": {"item": name, "n": int(change.get("inject_after_executor_requests") or 0)}},
            "text": change["text"],
        })
    # The session's backstops. An item with a budget is limited by it from its Ticket's opening; an item whose dataset
    # sets none has no limit of its own. The wall clock only catches what never ends: the longest budget, or
    # NO_BUDGET_BACKSTOP_SEC when an item has none, plus the longest review allowance, plus time for Main to open each Ticket in turn, plus slack. An item it
    # ends is `deadline` with cause `session`, apart from a budget. The turn count is a cost guard of 400 model requests
    # per item, off (null) in a no-budget batch, where only the wall clock remains. Neither is a measurement condition.
    known = [b for b in budgets if b is not None]
    longest = NO_BUDGET_BACKSTOP_SEC if None in budgets else max(known, default=NO_BUDGET_BACKSTOP_SEC)
    # Time in `review` calls is outside each budget, so the backstop leaves room for the longest review allowance.
    wall_sec = longest + max(review_budgets, default=0) + 300 * len(budgets) + 600
    limits = {"wallMs": int(wall_sec * 1000), "turnLimit": None if spec.get("no_budget") else 400 * len(budgets)}
    (env_dir / "session.json").write_text(json.dumps({"items": session_items, "messages": messages, "limits": limits}, indent=1), encoding="utf-8")
    # Harbor must not cut the session before its own backstop does.
    agent_timeout = max(float(spec.get("agent_timeout_sec") or 0), wall_sec + 300)
    (out / "task.toml").write_text(
        textwrap.dedent(
            f"""\
            schema_version = "1.0"
            artifacts = {json.dumps(artifacts)}

            [task]
            name = "pivot-bench/{spec['name']}"

            [verifier]
            environment_mode = "separate"
            timeout_sec = 1800.0

            [agent]
            timeout_sec = {agent_timeout}

            [environment]
            build_timeout_sec = 1800.0
            cpus = 4
            memory_mb = 4096
            storage_mb = 20480
            gpus = 0
            """
        ),
        encoding="utf-8",
    )


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    build(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8")), Path(sys.argv[2]))
