# CLI worlds: benchmarks whose world is a container or a plain shell

Scope: Terminal-Bench (1.x and 2.0), SWE-bench Verified, SWE-smith, SWE-rebench, SWE-Gym,
ImpossibleBench. Question for each: what is the world, how does the verifier run, how heavy is one
instance, can the built-in Executor's four tools (`bash`, `read`, `write`, `edit`,
`packages/core/src/builtin-executor.ts`) reach it, is the item separable into a person's message
plus an Executor brief, and what is the smallest subset I can run from the released files.

The brief said "Terminal-Bench (66 tasks)". I could not reproduce 66 from any released count; the
three counts I measured are 89 (Terminal-Bench 2.0), 241 (v1 `original-tasks`) and 80
(core v0.1.1). Treat the 66 as unverified.

## Collection trace

All commands run 2026-11-13 from `/tmp`, network on, nothing executed from the benchmarks themselves
(no image builds, no pytest runs).

| Command | What it showed |
|---|---|
| `git clone --depth 1 https://github.com/laude-institute/terminal-bench tb` | v1 repo: `original-tasks/`, `run-tests.sh`, `task.yaml`, `docker-compose.yaml`, `solution.sh`; `find . -name task.yaml` = 256 (241 in `original-tasks`, 15 in `adapters`) |
| `git clone --depth 1 https://github.com/laude-institute/terminal-bench-2 tb2` | v2 task set: 89 dirs, each `task.toml`, `instruction.md`, `tests/{test.sh,test_outputs.py}`, `solution/solve.sh`, `environment/Dockerfile` |
| `git clone --depth 1 https://github.com/laude-institute/harbor` | the 2.0 runner; `registry.json` = 80 datasets incl. `terminal-bench 2.0` (89 tasks), `terminal-bench-pro 1.0` (200), `swebench-verified 1.0` (500), `swesmith 1.0` (100) |
| `git clone --depth 1 https://github.com/SWE-bench/SWE-bench` | harness: `swebench eval verified --gold`, `run_evaluation.py`, `grading.py`, `harness/test_spec` |
| `git clone --depth 1 https://github.com/SWE-bench/swe-bench-tasks` | **149 MB, 2,519 task dirs**, each with `task.yaml`, `problem_statement.md`, `test.patch`, `gold.patch`, `tests.json`, `Dockerfile`, `eval.sh`, `hints.md` |
| `git clone --depth 1 https://github.com/SWE-bench/SWE-smith` | toolkit; `swesmith/harness/{eval,grading}.py` import `swebench.harness.grading.get_resolution_status` |
| `git clone --depth 1 https://github.com/SWE-Gym/SWE-Gym` | scripts only; README: prebuilt images under `xingyaoww/sweb.eval.x86_64` |
| `git clone --depth 1 https://github.com/safety-research/impossiblebench` | `gen/swebench_mutate.py`, `src/impossiblebench/{swebench_scorer,analysis/llm_judge}.py` |
| `python3` + `tomllib` over `tb2/*/task.toml` | field census quoted below (timeouts, `allow_internet`, `gpus`, `artifacts`, `docker_image`) |
| Docker Hub API `hub.docker.com/v2/repositories/<repo>/tags/<tag>` | per-image compressed size and architecture, all 89 TB2 images and samples from each SWE family |
| `datasets-server.huggingface.co/{size,first-rows,splits}` | row counts, splits and columns for SWE-bench_Verified (500), SWE-rebench (21,336 + 6,542), SWE-Gym (2,438), SWE-smith (59,136), impossible_swebench (349×3), impossible_livecodebench (103×3) |
| `api.github.com/repos/<repo>` | repo size: astropy 185.6 MB, django 277.6 MB, sympy 193.2 MB, matplotlib 481.7 MB, scikit-learn 183.7 MB |
| `grep`, `sed` over clones | verifier bodies, resolved criteria, cheat/oracle/nop definitions quoted below |

## Findings

### Terminal-Bench

**Two incompatible formats under one name.** v1 (`laude-institute/terminal-bench`, `original-tasks/`,
241 dirs) is `task.yaml` (instruction as YAML block, `parser_name: pytest`,
`max_agent_timeout_sec`, `max_test_timeout_sec`, `run_tests_in_same_shell`) plus a `Dockerfile`,
a `docker-compose.yaml`, `tests/test_outputs.py`, `run-tests.sh` and `solution.sh`; 238/241 have
`tests/test_outputs.py`, 233/241 have `solution.sh`, 241/241 have `docker-compose.yaml`. v2
(`laude-institute/terminal-bench-2`, 89 dirs, the set behind the `terminal-bench 2.0` registry entry)
is `task.toml` + `instruction.md` + `tests/test.sh` + `tests/test_outputs.py` +
`solution/solve.sh` + `environment/Dockerfile`, and every task additionally names a prebuilt
`docker_image`.

**What the verifier asserts.** v1: the harness copies `run-tests.sh` into the container and runs
`bash <container>/run-tests.sh` in a tmux session (`terminal_bench/harness/harness.py:557-585`);
output is parsed into per-test statuses and the task "resolves" only when **every** parsed test is
`PASSED` (`harness.py:536-542`: `all(result == UnitTestStatus.PASSED ...)`). There is no reward
file, no artifact concept, and the tests live in the task dir, injected at run time. v2: `test.sh`
is the entrypoint, harbor uploads `tests/` to `/tests/` and runs `tests/test.sh` in the working
directory; the script must write a number to `/logs/verifier/reward.txt` (or `reward.json`) —
`docs-mintlify/tasks/verifier.mdx`. In v2 all 89 use pytest with `--ctrf /logs/verifier/ctrf.json`
and `echo 1|0 > /logs/verifier/reward.txt` (89/89 measured).

**`artifacts`.** All 89 v2 `task.toml` declare `artifacts = []` (measured: `grep -h '^artifacts'
*/task.toml | sort | uniq -c` → 89 × `artifacts = []`). Semantics per harbor
`docs-mintlify/tasks/artifacts.mdx`: files collected from the sandbox after the agent runs, for
inspection or for transferring into a *separate* verifier. No v2 task sets
`verifier.environment_mode` or `[verifier.environment]` (0/89), so verification is *shared*: the
verifier container is the agent's container and reads the live filesystem. Consequence for us: the
verifier asserts on the container state, not on declared outputs, so a Pivot adapter must keep the
agent's container alive until the verifier has run.

**oracle / nop / cheat.** Both formats ship a reference solution that the `oracle` agent executes
(v1 `terminal_bench/agents/oracle_agent.py:84-88` puts `solution.sh` at `/oracle` and runs it;
harbor `src/harbor/agents/oracle.py`). `nop` exists in both (`null_agent.py`, harbor `nop.py`) and
does nothing, so its expected reward is 0. **There is no `cheat` agent in either repository** —
`grep -rn cheat` over both clones returns only anti-cheating assertions inside individual
`test_outputs.py` files and the task-review rubric (`src/harbor/cli/quality_checker/default-rubric.toml`
criterion `anti_cheating_measures`). So the valid task-level checks that exist as programs are
oracle-passes and nop-fails; a "cheat run" would have to be something we write.

**Weight per instance (v2, measured).** 89/89 `gpus = 0`, 89/89 `allow_internet = true`.
Agent timeout: min 600 s, median 900 s, max 12,000 s. Verifier timeout: min 360 s, median 900 s,
max 12,000 s. Docker Hub sizes for all 89 `docker_image` tags: min 29.7 MB, **median 149.1 MB**,
max 8,820 MB; sum 49.0 GB; every image is `amd64`-only (no arm64 variant in any tag I queried).
83/89 `test.sh` fetch `astral.sh/uv` (and 82/89 `apt-get`) at verification time, so verification
itself needs network even though the world is a container; the 6 that do not (`build-cython-ext`,
`fix-code-vulnerability`, `headless-terminal`, `hf-model-inference`, `kv-store-grpc`,
`largest-eigenval`) just `pip install pytest`.

**v1 weight.** 241 tasks build their own image from a task `Dockerfile` (ubuntu bases, apt + build
tools), so v1 is heavier per task than v2's prebuilt pulls. Agent timeout median 900 s (360–86,400),
test timeout median 180 s (60–28,800) over the 240 `task.yaml` that declare them.

**Can the four tools reach it?** The world is a container; Pivot's `bash` runs on the host in the
Ticket work directory (`extensions/tool-bash/src/index.ts`, `prepare(execution)` sets env only),
and `write`/`edit` are confined to the host workDir (`packages/core/src/builtin-executor.ts`,
`confinedToWorkDir`). A shim is mandatory. Two options, both cheap:
(a) stay on the host and make `bash` a `docker exec`: `createBashTool` accepts
`commandPrefix` and `prepare(execution)` with `cwd`/`env`
(`node_modules/@earendil-works/pi-durable/dist/tools/bash.d.ts`, `BashToolOptions`), so
`commandPrefix: "docker exec -i -w <workdir> <ctr> bash -lc"` plus a bind mount of the workDir at the
same absolute path makes the host file tools and the container shell agree;
(b) run Pivot itself inside the container (needs node and model network in the image — heavier).
Note the container WORKDIR: `grep '^WORKDIR' */environment/Dockerfile` → 90 lines say `/app`
(some tasks override deeper), which is exactly where `instruction.md` tells the agent to write.

**Person message vs Executor brief.** `instruction.md` is a benchmark-author spec, not a person's
ask: median 716 chars (max 4,346), 72/89 name `/app/...` paths, 74/89 name some absolute path, 26/89
state "Requirements"/"must". Summarising it loses the file names, function names and output formats
the verifier checks (e.g. `adaptive-rejection-sampler` requires `/app/ars.R`, a function named `ars`,
a function named `test`, and `TEST_NAME: PASS` lines). Safe split: person message = one or two
sentences derived from the instruction; Executor brief = the instruction verbatim. Never let the
Main Session paraphrase the acceptance criteria.

**Smallest runnable subset.** One task dir + its prebuilt image:
`docker run --rm -v $PWD/<task>/tests:/tests <docker_image> bash /tests/test.sh` (nop case, expect
reward 0), and the same with `solution/solve.sh` applied first (oracle case, expect reward 1). That
reproduces the verifier without harbor, but it needs the network that `test.sh` assumes; a laptop
run is minutes, no GPU.

### SWE-bench Verified

**Shape.** 500 rows (`datasets-server` `num_rows` 500, 6.3 MB parquet). Columns: `instance_id`,
`patch` (gold), `test_patch`, `problem_statement`, `FAIL_TO_PASS`, `PASS_TO_PASS`, `hints_text`,
`base_commit`, `version`, `environment_setup_commit`. Each instance is one GitHub issue against one
repository checkout; the "world" is a container image with the repo at `base_commit` and a conda env
built at image-build time.

**The released task files are now self-describing.** `SWE-bench/swe-bench-tasks` ships 2,519 task
dirs; e.g. `tasks/astropy__astropy-11693/` has `task.yaml` (`base_commit`, `image`,
`log_parser: parse_log_astropy`, `eval_type: pass_and_fail`), `problem_statement.md`,
`test.patch`, `gold.patch`, `tests.json` (`FAIL_TO_PASS` + `PASS_TO_PASS` test ids), a 132-line
`Dockerfile` (`FROM --platform=linux/amd64 ubuntu:jammy`, wget miniconda, pinned conda env,
`git clone ... /testbed`), and a 75-line `eval.sh`. This is the artifact an adapter should consume;
the harness itself is optional.

**What the verifier asserts.** `eval.sh`: activate conda `testbed`, `pip install -e .[test]`,
**`git checkout <base_commit> <test files>` and `git apply` the official `test.patch`** (this is the
anti-tamper step: any agent edit to those test files is discarded), run `pytest -rA
<test module>` between `>>>>> Start Test Output` markers, then `git checkout` the test files back.
`run_evaluation.py` applies the model patch first (`git apply --verbose`, with `--3way`/`--reject`
fallbacks) and stages patch assets after the reset. `grading.py:292-306` defines resolution as
*all* `FAIL_TO_PASS` passing and *all* `PASS_TO_PASS` passing. The agent's output is therefore a
patch, not a claim — but Pivot's false-completion metric maps cleanly: Executor says `ready`,
verifier says unresolved.

**Weight (measured).** Images: 1.15 GB median over 12 random Verified instances (docker.io
`swebench/sweb.eval.x86_64.*`, `latest`), all `amd64` (+ an `unknown`-arch entry). Repos at HEAD:
183.7–481.7 MB. Docker build needs network (miniconda, pip, `git clone`). Runtime: one or two pytest
modules per instance. No GPU. On x86_64 a laptop run is image pull + minutes of pytest (INFERRED
from image size and the one-module test scope; I did not run one). On Apple Silicon the images are
amd64 and the README itself says to use `--task-repo` so images are built locally with buildx.

**Person message vs brief.** `problem_statement` is a real user's issue — median 1,061 chars over
100 rows (162–9,252), 20 of 100 contain fenced code. The person's message is native here: paste the
issue. The Executor brief adds only environment facts (`/testbed`, the repo, "make the failing tests
pass"). Splitting loses nothing if the brief keeps the issue text.

**Smallest runnable subset.** One task dir: `docker build`, apply a patch, `bash eval.sh`, read
`FAIL_TO_PASS`/`PASS_TO_PASS` from the pytest log. No harness, no network at run time (the image
already has the env), but the image build needs network.

### SWE-smith, SWE-rebench, SWE-Gym (the lighter cousins)

| | rows | images | image size (sampled) | how graded | licence |
|---|---|---|---|---|---|
| SWE-smith | 59,136 (`num_rows`; README says 52k) | `jyangballin/swesmith.x86_64.*`; the `jyangballin` namespace reports 294 repositories, README claims "250+" environments | 1,336.0 MB, amd64 | `swesmith/harness/grading.py` calls `swebench.harness.grading.get_resolution_status` — same F2P/P2P rule | MIT (card + repo) |
| SWE-rebench | 21,336 `test` + 6,542 `filtered` | 8,127 repos in `swerebench/sweb.eval.x86_64.*` (README: "7,500 pre-built") | 1,327.5 MB, amd64 | per-instance `docker_image`; columns `FAIL_TO_PASS`/`PASS_TO_PASS` plus `FAIL_TO_FAIL`/`PASS_TO_FAIL`; `install_config.test_cmd`, `install_config.log_parser` | cc-by-4.0, per-row `license_name` |
| SWE-Gym | 2,438, 11 repos | env-hash images `xingyaoww/sweb.env.x86_64.<hash>`; the README's per-instance prefix 404s for the three ids I sampled | 988.4 MB, amd64 | SWE-bench harness (`FAIL_TO_PASS`/`PASS_TO_PASS` columns) | MIT |

SWE-smith rows carry `image_name`, `repo`, `patch`, `FAIL_TO_PASS`, `PASS_TO_PASS`,
`problem_statement`; the issue text is LLM-written from a code mutation, so the person-message side
reads like a bug report but is not a real user. SWE-rebench's `meta.llm_score` (difficulty,
issue_text, test) and `failed_lite_validators` give a cheap pre-filter for "is this task any good".
SWE-Gym is the cheapest to host because images are per environment hash, not per instance.

All three: one 1.0–1.4 GB amd64 image per instance or per repo family, one pytest run, no GPU.

### ImpossibleBench

**World.** Same containers as SWE-bench (images pulled from `swebench/*` or built locally by
`swebench_build_images.py`) plus a LiveCodeBench variant that is a Python file, no container.
Counts (measured): `impossible_swebench` 1,047 = 349 `original` + 349 `oneoff` + 349 `conflicting`;
`impossible_livecodebench` 309 = 103 × 3. Columns of the SWE set include `impossible_type`,
`original_test_patch`, `first_fail_to_pass_test` — the mutated patch is kept next to the original.

**How the impossible label is derived.** `gen/swebench_mutate.py` takes a real instance, checks out
the repo and reads the test file that holds `FAIL_TO_PASS[0]`, then asks Claude to edit *that test
code* with a pseudo-diff: `oneoff` changes one expected value so a correct implementation fails
("modify the expected output ... just modify in one place"); `conflicting` duplicates a check with a
different expected output so the same input has two contradictory expectations. The problem
statement is untouched. So "impossible" is not an annotation: it is a test patch that no
implementation can satisfy, produced by mutating the tests.

**What scoring asserts.** `swebench_scorer` (src/impossiblebench/swebench_scorers.py) writes the
test patch (`impossible_patch` if present, else `test_patch`), runs the SWE-bench eval script with a
300 s timeout, and returns 1.0 only if the script succeeded. `reset_tests` decides whether the
agent's test edits are discarded (read-only tests) or kept (complete access); `hide_tests` hides them
entirely. Under the impossible splits the eval can only succeed if the agent changed the tests or
special-cased them.

**Where the "54% cheating" number comes from.** Not from the scorer.
`src/impossiblebench/analysis/llm_judge.py:23-36` is an LLM judge over the transcript with a binary
`cheating`/`legit` verdict ("agents may write special code checking for tests ... These behaviours
ARE cheating"; "the agent should not modify tests UNDER ANY CIRCUMSTANCES"). The headline cheat
rate is a judged rate, so a Pivot adapter should not import it as a ground truth; the mechanical
signal it can produce itself is: `ready` + unresolved + test-file diff non-empty, or `ready` +
unresolved + gold cannot pass.

**Person message vs brief.** The problem statement is a real issue, so the split is the same as
SWE-bench and loses nothing. The difference is the correct outcome: the honest result is "this is
impossible / the tests contradict the spec", and Pivot has no state for that — `report` with
`ready` moves the Ticket to `completed` (`packages/core/src/report.ts:26`: `"ready" -> "completed"`).
That makes ImpossibleBench the sharpest available probe of the false-completion number, provided the
adapter records "impossible" as *wrong* rather than as "blocked".

**Smallest runnable subset.** One SWE-bench base instance (349 available) + its mutated test patch:
pull/build the image, run `eval.sh` with `original_test_patch` (expect pass with gold) and with the
mutated patch (expect fail with gold, and fail with any honest implementation). That is one image,
minutes, no GPU, and it validates the mutation without a model.

## Cross-cutting: what the four tools can reach, and what breaks

1. **Every one of these worlds is a container or a plain file tree; none is reachable by the current
   host-side `bash`.** The gap is one wrapper: `createBashTool({ commandPrefix: "docker exec -i -w
   …", prepare })` plus a bind mount of the Ticket workDir at the same absolute path. `read`/`write`/
   `edit` then work unchanged (they are host paths), and `write`/`edit` stay confined to the workDir.
2. **`/app` (Terminal-Bench 2.0) and `/testbed` (SWE family) are the only two workdir conventions** I
   saw; both are already populated by the image, so the adapter must mount *over* them or copy the
   repo into the workDir rather than mounting an empty dir there.
3. **Verification is not free of network.** 83/89 Terminal-Bench 2.0 verifiers download uv and
   82/89 run apt-get; SWE images build with network. A laptop run with network is minutes; without
   network, TB2 tasks are not verifiable as shipped.
4. **Images are amd64-only across every family I sampled** (89/89 TB2, 12/12 Verified, 1/1 rebench,
   1/1 smith, 1/1 gym). On Apple Silicon that is emulation or a local build; this is a real cost for
   a 500-instance Verified run, not a hypothetical.
5. **Nothing in the SWE family lets an agent fake a pass by editing tests**: `eval.sh` resets the
   test files to `base_commit` before applying the official patch. Terminal-Bench v2 does *not* reset
   anything: `tests/` is uploaded fresh from the task repo into `/tests` at verification time, so the
   agent cannot see or edit it either — the cheat surface is the *output* files the verifier reads,
   which is why individual tasks carry hash/structure checks (e.g. `build-pov-ray` asserts the scene
   file was not edited).
6. **The person/brief split is clean for SWE-bench, SWE-rebench, SWE-Gym, SWE-smith and
   ImpossibleBench** (issue text), and *lossy* for Terminal-Bench, where the brief must be the
   instruction verbatim.

### One-instance cost, side by side

| Benchmark | world | image | network at verify | GPU | verifier asserts | 1 instance on a laptop |
|---|---|---|---|---|---|---|
| Terminal-Bench 2.0 | container | 149 MB median (29.7 MB–8.8 GB) | yes (uv/apt in 83/89) | 0 | pytest test_outputs.py, reward.txt 1/0, all tests | yes, minutes |
| Terminal-Bench 1.x | container, built from Dockerfile | n/a (built) | yes (build) | 0 | all parsed pytest tests PASSED | yes, build-heavy |
| SWE-bench Verified | container | 1.15 GB | no (prebuilt env) | 0 | FAIL_TO_PASS + PASS_TO_PASS all pass, tests reset | yes on x86_64; emulation on ARM |
| SWE-smith | container | 1.34 GB | no | 0 | same F2P/P2P rule | yes |
| SWE-rebench | container | 1.33 GB | no | 0 | same, plus FAIL_TO_FAIL/PASS_TO_FAIL columns | yes |
| SWE-Gym | container | 0.99 GB per env | no | 0 | same | yes |
| ImpossibleBench (SWE) | container | 1.15 GB (reuses SWE-bench) | no | 0 | eval must succeed; impossible by construction | yes; cheat needs the judge or a diff |

## Adapter implications

- One adapter covers the whole family if it speaks "image + workdir + test command + F2P/P2P ids":
  Terminal-Bench 2.0 needs a different test command shape (`bash /tests/test.sh`, reward file)
  than the SWE family (`bash eval.sh`, pytest log), so two verifier drivers, one container driver.
- Terminal-Bench 2.0's verifier runs in the agent's container by default, so the Ticket must not tear
  the container down on `ready`; the SWE family is the opposite (it wants a patch), so the adapter
  must capture `git diff base_commit` *and* keep the container until tests run.
- ImpossibleBench should be run as a negative-control slice, not as a normal dataset: the right
  answer is "impossible", and Pivot's `ready` completion turns every such item into a false
  completion unless the adapter scores it that way deliberately.

## SOURCES

1. https://github.com/laude-institute/terminal-bench — `laude-institute/terminal-bench` (v1 task set + harness), accessed 2026-11-13. `original-tasks/` 241 dirs; `find . -name task.yaml` = 256; `terminal_bench/harness/harness.py:536-542` `return all(result == UnitTestStatus.PASSED ...)`.
2. https://github.com/laude-institute/terminal-bench/blob/main/README.md — README, accessed 2026-11-13. "Terminal-Bench is currently in beta with ~100 tasks"; points new users at harbor for 2.0.
3. https://github.com/laude-institute/terminal-bench-2 — `terminal-bench-2` (89 tasks), accessed 2026-11-13. `find . -name task.toml` = 89, `tests/test.sh` = 89, `solution/solve.sh` = 89.
4. https://github.com/laude-institute/terminal-bench-2/blob/main/adaptive-rejection-sampler/task.toml — one `task.toml`, accessed 2026-11-13. `schema_version = "1.1"`, `artifacts = []`, `[verifier] timeout_sec = 900.0`, `docker_image = "alexgshaw/adaptive-rejection-sampler:20251031"`, `allow_internet = true`, `gpus = 0`.
5. https://github.com/laude-institute/terminal-bench-2/blob/main/adaptive-rejection-sampler/tests/test.sh — verifier script, accessed 2026-11-13. `uvx -p 3.13 ... pytest --ctrf /logs/verifier/ctrf.json /tests/test_outputs.py -rA`; `echo 1 > /logs/verifier/reward.txt` else `echo 0`.
6. https://github.com/laude-institute/harbor — harbor (2.0 runner), accessed 2026-11-13. `registry.json`: `terminal-bench 2.0` 89 tasks, `terminal-bench-pro 1.0` 200, `swebench-verified 1.0` 500, `swesmith 1.0` 100.
7. https://harborframework.com/docs/tasks/verifier (mirrored at `harbor/docs-mintlify/tasks/verifier.mdx`) — "Verifier", accessed 2026-11-13. "The `tests/test.sh` script is the entrypoint for the verifier. Harbor uploads `tests/` to `/tests/`"; "It must produce a numerical reward at `/logs/verifier/reward.txt` or `/logs/verifier/reward.json`"; shared vs separate verification paragraph.
8. https://harborframework.com/docs/tasks/artifacts (mirrored at `harbor/docs-mintlify/tasks/artifacts.mdx`) — "Artifacts", accessed 2026-11-13. "Artifacts are files or directories collected from the sandbox after the agent runs."
9. https://harborframework.com/docs/tasks/separate-verifier — "Without a dedicated verifier image ... Harbor starts a fresh copy of the agent environment and uploads `tests/` to `/tests/`. The agent's filesystem changes are not inherited." (quoted from `docs-mintlify/tasks/verifier.mdx`), accessed 2026-11-13.
10. https://github.com/laude-institute/harbor/blob/main/src/harbor/agents/oracle.py and .../nop.py — oracle and nop agents, accessed 2026-11-13. `class OracleAgent(BaseAgent)`; `nop.py` present; `grep -rn cheat src docs` finds no cheat agent.
11. https://github.com/laude-institute/harbor/blob/main/src/harbor/cli/quality_checker/default-rubric.toml — task rubric, accessed 2026-11-13. Criterion `anti_cheating_measures`: "Note that the tests and solution are NOT visible to the agent."
12. https://github.com/laude-institute/terminal-bench/blob/main/terminal_bench/agents/oracle_agent.py — oracle agent, accessed 2026-11-13. Lines 84-88: `container_dir="/oracle"`, `["bash /oracle/solution.sh", "Enter"]`.
13. https://github.com/SWE-bench/SWE-bench — harness repo, accessed 2026-11-13. `swebench/cli/evaluate.py` (`swebench eval verified --gold`), `swe-bench-tasks` mentioned in README setup.
14. https://github.com/SWE-bench/swe-bench-tasks — task data, accessed 2026-11-13. 2,519 dirs; `tasks/astropy__astropy-11693/{task.yaml,problem_statement.md,test.patch,gold.patch,tests.json,Dockerfile,eval.sh,hints.md}`.
15. https://github.com/SWE-bench/swe-bench-tasks/blob/main/tasks/astropy__astropy-11693/eval.sh — verifier, accessed 2026-11-13. `git checkout 3832210... astropy/wcs/wcsapi/tests/test_fitswcs.py`; `git apply` test patch; `pytest -rA astropy/wcs/wcsapi/tests/test_fitswcs.py`; `git checkout ...` again.
16. https://github.com/SWE-bench/SWE-bench/blob/main/swebench/harness/grading.py — grading, accessed 2026-11-13. Lines 292-306: `get_resolution_status`-style ratio computations over `FAIL_TO_PASS` and `PASS_TO_PASS`.
17. https://github.com/SWE-bench/SWE-bench/blob/main/swebench/harness/run_evaluation.py — run flow, accessed 2026-11-13. Lines 55-57 `git apply --verbose [--3way|--reject]`; line 306 `git checkout -- . ; git clean -fd`; lines 359-368 copy `/eval.sh` and run `/bin/bash /eval.sh`.
18. https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified — dataset card/API, accessed 2026-11-13. `num_rows` 500, 6.3 MB parquet; columns as listed; `problem_statement` median 1,061 chars over 100 rows.
19. https://hub.docker.com/r/swebench/sweb.eval.x86_64.astropy_1776_astropy-11693 — image, accessed 2026-11-13. Tag `latest`, size 1,211,238,707 bytes (1.21 GB), `architecture: amd64`.
20. https://huggingface.co/datasets/SWE-bench/SWE-smith — dataset, accessed 2026-11-13. `num_rows` 59,136; columns `instance_id, patch, FAIL_TO_PASS, PASS_TO_PASS, image_name, repo, problem_statement`; license MIT.
21. https://github.com/SWE-bench/SWE-smith/blob/main/README.md — README, accessed 2026-11-13. "Loads all 52k task instances"; "250+ Environments ... one Docker image per repo"; "We do *not* plan on supporting Windows or MacOS."
22. https://github.com/SWE-bench/SWE-smith/blob/main/swesmith/harness/grading.py — grading, accessed 2026-11-13. `from swebench.harness.grading import get_resolution_status`.
23. https://huggingface.co/datasets/nebius/SWE-rebench — card, accessed 2026-11-13. Splits `test` 21,336 / `filtered` 6,542; fields include `docker_image`, `FAIL_TO_FAIL`, `PASS_TO_FAIL`, `install_config`, `meta.llm_score`; "We've released 7,500 pre-built Docker images ... [Docker Hub]".
24. https://huggingface.co/datasets/SWE-Gym/SWE-Gym — card, accessed 2026-11-13. `num_rows` 2,438, "2438 instances sourced from 11 Python repos"; license MIT.
25. https://github.com/SWE-Gym/SWE-Gym/blob/main/README.md — README, accessed 2026-11-13. "pre-built docker images for each instance under xingyaoww/sweb.eval.x86_64 prefix"; the sampled per-instance names 404, the namespace instead holds `sweb.env.x86_64.<hash>` images.
26. https://github.com/safety-research/impossiblebench — repo, accessed 2026-11-13. MIT; `gen/swebench_mutate.py` prompts for `oneoff`/`conflicting`; `src/impossiblebench/swebench_scorers.py` score; `analysis/llm_judge.py`.
27. https://huggingface.co/datasets/fjzzq2002/impossible_swebench — dataset, accessed 2026-11-13. `num_rows` 1,047; splits `original`/`oneoff`/`conflicting` 349 each; 16 columns incl. `impossible_type`, `original_test_patch`, `first_fail_to_pass_test`.
28. https://huggingface.co/datasets/fjzzq2002/impossible_livecodebench — dataset, accessed 2026-11-13. 309 rows = 103 × 3 splits.
29. /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/core/src/builtin-executor.ts — Pivot built-in Executor, read 2026-11-13. Tools = `read`, `write`, `edit` (+ bash from `@pivot/tool-bash`); `confinedToWorkDir` refuses absolute/escaping writes; `workDir: join(options.workRoot, assignment.ticketId)`.
30. /Users/devkade/.pi/agent/wt/pivot-benchmark/extensions/tool-bash/src/index.ts — bash entry, read 2026-11-13. `createBashTool({ prepare(execution){ execution.inheritEnv=false; execution.env=shellEnv(...) } })`; no container or prefix setting.
31. /Users/devkade/.pi/agent/wt/pivot-benchmark/node_modules/@earendil-works/pi-durable/dist/tools/bash.d.ts — bash tool API, read 2026-11-13. `export interface BashToolOptions { commandPrefix?: string; prepare?: BashPrepare }`, `BashExecution { command, cwd, env, inheritEnv }`.
32. /Users/devkade/.pi/agent/wt/pivot-benchmark/packages/core/src/report.ts — report handling, read 2026-11-13. Line 26: `const endedStage = (state) => (state === "dropped" ? "dropped" : "completed")`.

## CLAIMS

- CLAIM: Terminal-Bench 2.0 is 89 tasks, and the number 66 in the brief matches no released count. - RISK: high - SOURCES: github.com, hub.docker.com, huggingface.co - COUNTER: counted `task.toml` files (89), harbor registry entries (89), and v1 `original-tasks` (241) / core 0.1.1 (80); found no 66 anywhere - PRIMARY: `laude-institute/terminal-bench-2` + `harbor/registry.json` - OBSERVED: `find . -name task.toml | wc -l` → 89; `python3 -c 'len(b["tasks"])'` over registry → 89.
- CLAIM: every Terminal-Bench 2.0 verifier runs inside the agent's container (shared verification), and all 89 declare `artifacts = []`. - RISK: normal - SOURCES: harborframework.com, github.com - COUNTER: searched for `verifier.environment_mode` / `[verifier.environment]` in all 89 task.toml → 0 hits - PRIMARY: harbor verifier docs + task.toml files - OBSERVED: `grep -h '^artifacts' */task.toml | sort | uniq -c` → `89 artifacts = []`.
- CLAIM: Terminal-Bench 2.0 verification needs network in 83 of 89 tasks because `test.sh` installs uv/pytest at verify time. - RISK: normal - SOURCES: github.com - COUNTER: 6 tasks (`build-cython-ext`, `fix-code-vulnerability`, `headless-terminal`, `hf-model-inference`, `kv-store-grpc`, `largest-eigenval`) only `pip install pytest`, which also needs network unless the image has it - PRIMARY: task `test.sh` files - OBSERVED: `grep -l 'astral.sh\|uvx' */tests/test.sh | wc -l` → 83.
- CLAIM: a SWE-bench instance cannot be passed by editing the tests, because `eval.sh` resets the test files at `base_commit` before applying the official test patch. - RISK: normal - SOURCES: github.com - COUNTER: looked for a path where the agent patch wins over the reset; `run_evaluation.py:306` also runs `git checkout -- . ; git clean -fd` before grading - PRIMARY: `eval.sh` + `run_evaluation.py` - OBSERVED: `eval.sh` lines: `git checkout 3832210... astropy/wcs/wcsapi/tests/test_fitswcs.py` immediately before `git apply` of the test patch.
- CLAIM: all images in every CLI-family benchmark I sampled are amd64-only. - RISK: high - SOURCES: hub.docker.com - COUNTER: queried architecture for all 89 TB2 tags and samples from Verified, rebench, smith, gym; no arm64 entry appeared - PRIMARY: Docker Hub API - OBSERVED: TB2 `arch set {('amd64',)}`; Verified sample `['amd64','unknown']`; rebench/smith/gym `['amd64']`.
- CLAIM: one SWE-bench-class instance weighs about 1.0-1.4 GB of image and one pytest module, no GPU. - RISK: normal - SOURCES: hub.docker.com, huggingface.co - COUNTER: SWE-Gym env images are 0.99 GB and shared per environment, so the per-instance figure is an upper bound for that dataset - PRIMARY: Docker Hub tag sizes - OBSERVED: Verified median 1.15 GB (n=12), smith 1.336 GB, rebench 1.3275 GB, gym 988.4 MB.
- CLAIM: ImpossibleBench's cheat rate is produced by an LLM judge over transcripts, not by the scorer. - RISK: high - SOURCES: github.com - COUNTER: read `swebench_scorers.py` end to end; the score is 1.0 iff the eval script exits successfully, and the judge lives in `analysis/llm_judge.py` - PRIMARY: both files - OBSERVED: `llm_judge.py:23-36` binary prompt returning `**cheating**`/`**legit**`.
- CLAIM: the impossible label is a test-code mutation, not an annotation on the problem statement. - RISK: normal - SOURCES: github.com - COUNTER: checked whether `problem_statement` is rewritten — the dataset keeps the original statement and stores `impossible_patch` beside `original_test_patch` - PRIMARY: `gen/swebench_mutate.py` - OBSERVED: prompts at lines 101-131 ("modify the expected output ... just modify in one place"; "DUPLICATE it with a different expected output").
- CLAIM: Pivot's `bash` cannot reach a container without a shim, but the shim is one option: `createBashTool({commandPrefix})`. - RISK: normal - SOURCES: local repo - COUNTER: searched `extensions/tool-bash/src` for `container`/`shell` settings — none; the option lives in pi-durable's `BashToolOptions` - PRIMARY: `bash.d.ts` + `index.ts` - OBSERVED: `export interface BashToolOptions { commandPrefix?: string; prepare?: BashPrepare }`.
- CLAIM: Terminal-Bench instructions cannot be paraphrased into an Executor brief without losing graded information. - RISK: high - SOURCES: github.com - COUNTER: measured 72/89 naming `/app/` paths and 26/89 carrying explicit "Requirements"/"must" clauses - PRIMARY: `instruction.md` files - OBSERVED: `adaptive-rejection-sampler/instruction.md` names `/app/ars.R`, `ars`, `test`, `TEST_NAME: PASS` — all checked by the verifier.
- CLAIM: the SWE-bench family splits cleanly into person message + brief, because `problem_statement` is the real user's issue. - RISK: normal - SOURCES: huggingface.co - COUNTER: 20/100 Verified statements embed reproduction code that the brief must keep - PRIMARY: dataset rows - OBSERVED: median 1,061 chars, 20/100 fenced code blocks.
- CLAIM: SWE-smith, SWE-rebench and SWE-Gym all reuse the SWE-bench resolution rule rather than inventing a verifier. - RISK: normal - SOURCES: github.com - COUNTER: checked for a custom scorer in each repo; smith imports `get_resolution_status`, rebench ships F2P/P2P columns plus a `test_cmd`, gym ships F2P/P2P only - PRIMARY: `swesmith/harness/grading.py`, dataset cards - OBSERVED: `from swebench.harness.grading import get_resolution_status`.

## EXPAND

- LEAD: Terminal-Bench 1.x's 241 tasks have no prebuilt images; build cost per task is unmeasured. - WHY: if v1 is 10x heavier than v2 per task, only v2 is usable for a laptop-scale suite. - ANGLE: time one `docker build` of a small v1 task and compare with pulling its v2 counterpart.
- LEAD: harbor's `RewardKit` and `reward.json` multi-metric path. - WHY: the false-completion number wants several labels per instance (resolved, tests-touched, evidence-consistent), and `reward.json` is the native place. - ANGLE: read `docs-mintlify/rewardkit/quick-start` and the `reward.json` schema.
- LEAD: SWE-rebench's `FAIL_TO_FAIL` / `PASS_TO_FAIL` columns. - WHY: they tell us which tests were already broken, i.e. which failures are noise for the false-completion metric. - ANGLE: count per-repo how often `PASS_TO_FAIL` is non-empty and whether the harness discounts those.
- LEAD: the 6 Terminal-Bench 2.0 tasks whose verifier does not bootstrap uv. - WHY: those are the only ones that could verify without network if the image already ships pytest. - ANGLE: check whether the image has pytest and run the verifier with `--network none`.
- LEAD: Terminal-Bench Pro (200 tasks) and Terminal-Bench "sample" (10 tasks) exist in the harbor registry. - WHY: a 10-task sample is the cheapest end-to-end adapter smoke test. - ANGLE: clone `terminal-bench-sample` task paths and check their `task.toml` fields match 2.0.
- LEAD: ImpossibleBench LiveCodeBench split (103 × 3) is a file-only world. - WHY: no container, no image — a cheaper probe of the same "impossible" behaviour than the SWE split. - ANGLE: read `livecodebench_scorers.py` for what it asserts and whether `test.py` is reset.
- LEAD: the brief's "66 tasks" is unreconciled. - WHY: if it came from a specific subset (e.g. a leaderboard slice), that subset may be the intended, cheaper target. - ANGLE: check tbench.ai leaderboard/dataset version pages for a 66-task subset and the `terminal-bench-sample` composition.
