# Reviewer wording replay

Replay a reviewer on frozen work, once with the delivered brief and once with the same brief plus the verbatim original task. This text-only experiment does not rerun an Executor, change a completion gate, or measure whether an Executor would fix a finding. It uses a short replay-specific reviewer instruction; it does not reproduce the historical Pivot reviewer's tool access or full prompt.

## Prepare inputs

- Put the archived brief, original task, and relative paths to UTF-8 artifacts in a case list. Each entry has `id`, `kind`, `brief`, `task`, and `evidence` (a nonempty list of paths relative to the case file). Paste the original text unedited, including whitespace and line breaks. Select work evidence both arms can read verbatim: for example, an archived diff and relevant work outputs. Do not include reviewer transcripts, rebuttals, label files, expected outputs, or hidden verifier results. The tool does not infer the provenance of files you supply.
- Prepare a separate label object keyed by case ID. Have someone independently judge each artifact against the original task, without seeing replay outputs. Record `expected` (`pass`, `fail`, or `null`) and `basis` (the requirement and evidence behind the label). Freeze it before the first call, for example by retaining the reviewed label and artifact revisions in version control. Labels and case IDs are not sent to either reviewer. Use `null` and `kind: "unsettled"` when the task does not establish the relevant requirement.
- Include at least one `wording-disagreement` case (the brief drops or changes a stated requirement) and one `agreement-control` (the brief preserves the requirement). Keep the cases and labels fixed across runs. Synthetic cases demonstrate the mechanism, not the frequency of brief errors in benchmark trials.

## Run offline

From the repository root, set `archive` to the absolute path of an existing bench archive (with `jobs/`, `results/`, and `runs.jsonl`). This recipe uses its historical data read-only and writes the replay and rebuilt explorer into a scratch directory:

```sh
fixture=bench/replay/fixtures/reviewer_task
bench_dir=$(mktemp -d)
mkdir "$bench_dir/results"
ln -s "$archive/jobs" "$bench_dir/jobs"
ln -s "$archive/runs.jsonl" "$bench_dir/runs.jsonl"
for report in "$archive"/results/*.md; do ln -s "$report" "$bench_dir/results/"; done
python3 bench/replay/reviewer_task.py "$fixture/cases.json" \
  --labels "$fixture/labels.json" --model fixture-model \
  --runner "python3 $fixture/fake_reviewer.py" --out "$bench_dir/results"
python3 bench/explorer/build.py "$bench_dir"
```

Open `results/explorer/reviewer.html` inside that bench directory and follow the paired replay link. `reviewer_task.json` stores both requests and results, evidence bytes represented as text with SHA-256 digests, and the separate labels. `reviewer_task.md` gives the verdict and cost summary. The explorer checks the two recorded requests against the labeled task block, evidence, instructions, and configuration, then shows both requests. Its usual credential redaction applies to displayed text; the JSON is unredacted. Only use and share artifacts you are permitted to disclose. The fixture adapter is deterministic: its verdicts and token counts test the plumbing, not reviewer quality or cost.

## Run a reviewer

```sh
python3 bench/replay/reviewer_task.py "$cases" --labels "$labels" \
  --model "$reviewer_model" --chat-url "$chat_completions_url" \
  --out "$bench_dir/results"
```

Set `chat_completions_url` to an authorized OpenAI-compatible chat completions endpoint that accepts `max_tokens`. Set `OPENAI_API_KEY` for authenticated HTTPS endpoints; redirects are refused. The command sends the task, brief, and evidence to that endpoint. Use a pinned model revision and a fresh scratch bench directory for each run so earlier results are not overwritten. Alternatively, `--runner` accepts a trusted command that reads the chat request JSON on stdin and writes one JSON object with `content` and optional `input_tokens` and `output_tokens`. The adapter must use the request as supplied with no hidden context, tools, or cross-call state. Each case makes two stateless calls; the starting arm alternates across cases.

A **true flip** moves from a wrong verdict to the pre-labeled verdict; a **false flip** moves the other way. Only valid pairs with a settled label and two pass/fail verdicts contribute to those counts. Abstentions and call errors are counted separately by arm. A call error gives a nonzero exit after writing the results. Token usage (with reporting coverage) and elapsed time are shown by arm; money depends on the endpoint's rates. Input evidence is sent twice, and the plus-task arm also pays for the task block. A zero-flip result does not establish equivalence: model variability and case selection still matter.
