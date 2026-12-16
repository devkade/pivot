import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { builtinExecutorPrompt, createBuiltinExecutor } from "../src/builtin-executor.ts";
import { CONTINUE_TEXT, NUDGE_TEXT, SELF_CHECK_TEXT } from "../src/builtin-self-check.ts";
import { parseSections, readPrompt, readSections } from "../src/prompt-files.ts";
import * as messages from "../src/messages.ts";
import { MAIN_PROMPT } from "../src/messages.ts";
import { createCoreExtensions } from "../src/tools.ts";

const sha = (text: string): string => createHash("sha256").update(text).digest("hex");

// The core's wording was measured. A change to prompts/*.md must change these hashes in the same
// commit, so a wording change is always a visible, intended edit. Recompute with `node -e` over the exported constants.
const PINNED = {
  // 11: the retry_ticket tool is gone; the failed-Report bullet now points at deliver like any completed ticket.
  // 11: a news report is a `progress` Report Main is told to pass on as news, not as a sign of life. The note tool was
  // folded into progress, so executor.md is main's text again and the news guidance is in that tool's description.
  // 13: core never posts a Main run's final text; `reply` is the only way an answer or a Report's result is delivered.
  // The merge keeps both: main.md's heartbeat bullet still carries 11's news sentence beside 13's reply-only rule.
  // read_tickets: find_tickets and read_ticket merged into one tool; the status bullet adds that a quiet ticket's activity,
  // not the age of its last report, says whether anything is still running.
  // 14: the core no longer posts a start notice; after create_ticket Main says one short line in the new thread itself.
  // 15: four bullets after the "several separate pieces" one say what that sentence left out: a deliverable is one
  // mergeable change and one pull request, independence is no shared result and no shared file, a chain or a stack is
  // one Ticket, a dependent waits for a merge rather than a ready report (and the ready report tells the person what it
  // unblocks, so the wait can end), and a request too large becomes one plan Ticket whose report is a table. The
  // original sentence is left byte for byte (REVIEW.md R-01): it still says how to make several calls. The routing
  // eval's decomposition scenes (packages/e2e/eval/routing/scenes.ts) pin the shape of the rule.
  // Keep full-content progress relays and Main-only heartbeats alongside the per-Ticket model and exact-ID rules.
  // The combined MAIN_PROMPT measures 10585 characters; both branches' appended guidance is retained.
  // The per-Ticket thinking level: one appended bullet, the same rule the model's two already carry. MAIN_PROMPT
  // measured 10260 characters (+175) on its own; the combined text above is left byte for byte.
  // Generalize Main-only routing to all interim Reports without hiding questions; that text alone measured 10410
  // characters, so this pin is the two changes together, recomputed from main.md rather than either side's value.
  // The language rule now also covers every word the person reads from Main, relays included (a report's result, a
  // note, a progress line, a question), and says code, identifiers, commands, paths and quoted text stay as they are.
  // MAIN_PROMPT measures 10767 characters with the interim-Report routing and this language rule together.
  // read_entry: one entry of Main's own conversation by id, the id a trigger card's `in reply to:` line names when a
  // person replies to one of Main's own messages or a relayed report; those have no triggerId in any Thread. The bullet is
  // conditional, because no source sends an entry id yet, and it allows the neighbours the tool offers. Appended after the
  // last bullet, so every earlier line of main.md is left byte for byte (11395 characters).
  // One bullet after the last one carries the person's decisions into the brief and attributes a ready Report's
  // verification to the worker that claimed it, on top of the merged progress Report: Main measures 11,282 characters
  // (10,983 before it, +299). Every earlier line of main.md is left byte for byte.
  // The reopen rule: a completed or dropped Ticket reopens only when the message continues or corrects its deliverable,
  // new work on the same topic is a new Ticket, and a question's answer or a merge request still goes to that Ticket.
  // REVIEW.md R-01 holds: the bullet's original two sentences stay byte for byte and the rule is written after them.
  // Main measures 11,161 characters (10,680 before it, +481). The routing eval's goal-rule scenes and the history eval's
  // cases cover the three answers.
  // #692: two appended bullets, earlier lines byte for byte: a schedule's fire is the person's standing instruction and
  // starts Tickets only when its card says that schedule may start them (never a merge, deploy or publish); and Main
  // hands over its own follow-up with deliver's mainNote, marked as Main's, under the same reopen rule.
  // Main measures 12,088 characters (11,161 before it, +927).
  // #306: two appended bullets, every earlier line byte for byte: Main records questions with ask and writes each one
  // with its id (an unnumbered batch gets answers nobody can map; an answer naming an id closes that question, and the
  // card marks one that names none while several are open ambiguous); and the person's "what is waiting on me" is
  // answered from read_waiting, never from memory, which a compaction or /clear can empty.
  // #693: two appended bullets, every earlier line byte for byte: a pending decision is recorded with decide request
  // linked to its question (never an approval), an explicit scoped approval is recorded from the person's message with
  // a verbatim quote and checked before use, and the ledger is read with read_decisions, never rebuilt from memory.
  // #498: one appended bullet, every earlier line byte for byte: recall finds earlier decisions and discussion by
  // meaning from Main's own durable history after compaction or /clear, confirms each candidate with read_entry, and
  // never grants authority; an approval is checked in read_decisions and used only with decide. Main measures 14,808
  // characters.
  main: "1fc817d0aa64c594037657e3044926533147cc4dc40702ebe9b33140e27e50a5",
  // 15: one line says what a plan Ticket's report is (one table, no code), because a plan Ticket is now a practice
  // Main's text names rather than a tool.
  // Keep Main-only substantive-note guidance without encouraging routine updates, retaining the original core text and the existing note limits.
  // One more line right after the one that says the person reads only what `report` sends: everything the person reads
  // from the Executor (a Report's text, its questions and its progress notes) is written in the person's language, and
  // code, identifiers, commands, paths and quoted text stay as they are. Every earlier line is left byte for byte;
  // executor.md grows from 1398 to 1596 characters (+198).
  // One appended line in self-check.md keeps a passing test, lint or CI run in the one `checks:` line, says it stands
  // in place of the earlier "commands run and their results", and puts "none was used" in `text` rather than `evidence`.
  // self-check.md grows from 1125 to 1347 characters (+222) and the composed prompt reaches 2,944 characters;
  // every earlier line of both files is left byte for byte.
  // Replace start/step heartbeats and separate notes with one meaningful progress report, then drop the executor guidance
  // the tool description already carries: composed prompt is 2,722 characters.
  // The language sentence now says where the language comes from rather than "the language the person wrote in", which
  // the brief beside it (Main's writing) could contradict: the `Report language:` line of this Ticket's prompt, or the
  // person's own messages when it carries none. Its coverage gains a Report's evidence, its progress notes and raw
  // command output. It is the one place the instruction is written: the per-Ticket line is only the language's name
  // (messages.ts `reportLanguageLine`). executor.md grows from 1,375 to 1,524 characters (+24 words) and the composed
  // prompt reaches 2,873 characters; the lines around it are left byte for byte.
  // #694: one appended line: before a merge, call `check_overlap` and name any file another open Ticket or pull
  // request changes too; a shared file is a warning, not a conflict. Every earlier line is byte for byte; executor.md
  // grows from 1,524 to 1,792 characters (+268) and the composed prompt reaches 3,139 characters.
  executor: "3fc7e3623b092fcbaaed863bdafcb73ac70b941e04f068349012c91e4a3b25f6",
  selfCheck: "08cb41e2ab9a956543be23fe3eb01d60341ae51f66d880ff6f195a0229dd1e25",
  nudge: "73992fbfbbcf43aced7bfb627329d2f11f5af727f96500ac637bee4b83f3f9fc",
  // The continue a run the Host cut off (turn_limit, model_error) gets; written with the turn-cap fix (ticket 4d1a98966bb7e16e).
  continue: "87f154cb7005c1efaad2e7d9e61e694dead9fbe6edd389adb32bed0c64b778a5",
  // pi-coding-agent 1.7.0's preamble (in Pivot's name), tool snippets and tool guidelines, measured against the line alone
  // on 15 live Tickets each (PR 316); then a read rule that names cat, head, tail and sed -n, measured the same way; then a
  // preamble per role, Main's and the Executor's, once Main got the same sections; then one bash rule for both roles, that
  // a command outliving its call comes back as a message (never poll); then a second bash rule, that a search uses rg and
  // ast-grep. Both bash rules are measured together, since they render as one block.
  codingTools: "2ce153b6c38b5e1209ede6c232b1efc1358f5cda5fcaeff5943ee38002adb577",
  executorDescription: "3e28a2f9f58a51ef995f324d2276444657d0c772dc7a927d38e85fec3347fb20",
};

const TOOL_PINS: Record<string, string> = {
  // The title is the person's language; the id's English words come from a translated `slug` Main passes.
  // 14: creating a ticket posts nothing in its thread; Main's own reply there is what the person sees.
  // The workspace paragraph: Main names the repository from the request's evidence, asks once when it is ambiguous, and
  // never carries the last one over.
  // 15: the deliverable ceiling (one mergeable change, one pull request), the stack exception, several independent
  // pieces as several calls in one turn, and the rule that a dependent piece waits for a merge, not for a ready report.
  // 26: one appended line says when to set `doneWhen` (only when the person's own words name a check, never an invented
  // command) and that it must pass before a ready report counts; the rest of its behaviour is in the parameter's own
  // description, so Main's prompt grows by one line. Every earlier line is byte for byte; the description measures
  // 2,455 → 2,625 bytes and 430 → 458 words. A first draft of this paragraph was 577 bytes longer and moved
  // `compaction-long-run.test.ts` LR2's first compaction one filler earlier, which is why its kept window is smaller now.
  // #692: one appended paragraph: a schedule's fire starts Tickets only when its brief names work and its card says that
  // schedule may start them, and no fire approves a merge, deploy or publish.
  // #694: one appended paragraph: a `warning:` line on the result when the brief names a file another open Ticket or
  // pull request is already changing, listing those files and the work that changes them; a warning, never a block.
  create_ticket: "b01d4774754a83893d166330732b0c67b7c93415ca78511dd065c08f22661ed5",
  // The optional context and pointsAt: when a message points back at something, Main adds its reading beside it.
  // The reopen sentence is kept as it was and the narrowing rule follows it: a rejoin continues or corrects that
  // Ticket's deliverable, and new work on its topic is a new Ticket. The description measures 1,071 characters.
  // #692: one appended paragraph on `mainNote`: Main's own message to a ticket, marked as Main's, under the reopen
  // rule the paragraph above states, and `ticketId` alone with it.
  deliver: "e07b144ce9dbf53461dd6cb743357659a474ea615567067ec409d701a94fb5f8",
  reply: "e06e303b620b4a13858d096939c94de1672b8f28f2d9e8a4c82933d26471fa5e",
  stop_ticket: "32512efcbad7fb4a1c6afe26193254aee7f03af95605082e4e67e17ede33f010",
  // find_tickets' wording with read_ticket's folded in (a ticketId reads one ticket) and the activity it now shows.
  read_tickets: "562b19b2dd6756b27d6b0b2f6631b184cf42bbb43e2f53dc9668599a02495256",
  read_health: "067ea58c111b651ebf38dfedce63951da03681a823084bf75abcc93eb9e03950",
  // One entry of Main's own conversation, read by the id a reply line names, with the neighbours on request; the wording
  // says what the neighbours are (one short line each) and the answer's own bound.
  read_entry: "913526a796c604ba8745a846c2358a030643abb275b7bce9b47e6e7a2833cf2c",
  // #498: recall earlier decisions and discussion by meaning from Main's own durable history, with verification paths
  // and the rule that a historical hit is never current approval or authority.
  recall: "72c01fd4e36fdeeced47f74aa8a8b36b0a016f0e8b8da1af17120ae2080829b0",
  // 16: a Report may carry a picture beside the summary (diagram, chart, table, mermaid, file), as data.
  // 17: a Report may carry `parts` (how, changed, picture, commands, next, differences); `next` is display-only.
  // 18: a Report may carry `interview` (title, one to eight choice/text questions) instead of `question`.
  // 19: the prose no longer restates the field shapes the JSON Schema descriptions carry (picture kinds, part order,
  // question kinds, next/free-text rules); it keeps the rules a schema cannot state (the working-folder path, the plan's
  // table row, one picture, the summary). The tool falls from 20,277 to 19,244 characters, measured as its description
  // plus the parts, picture and interview schemas (#443).
  // 20: append concrete A2UI part-selection guidance, including code changes and the preview boundary.
  // report.md grows from 1,545 to 3,086 bytes (+240 words); the existing prompt remains an exact prefix.
  // 21: append common final-Report rules and an on-demand skill pointer, never inline the five templates.
  // Description: 3,085 → 3,781 UTF-8 bytes, 504 → 603 words; inline draft was 11,915 bytes / 1,847 words.
  // The skill is 9,082 bytes across SKILL.md and five templates, read on demand (schema unchanged).
  // Existing report.md stays an exact prefix; report-templates assets are pinned in agent-skills tests.
  // 22: disallow option preview cards in every Report, superseding the earlier preview allowance.
  // Description: 3,781 → 4,087 UTF-8 bytes, 603 → 648 words; skill: 9,082 → 9,428 bytes.
  // 23: a new Report gives its body as ordered blocks, so the fixed order and one-picture rules are the older `parts`
  // form; a structure picture is a graph of nodes and edges. Description: 4,087 → 4,921 UTF-8 bytes (+156 words); the
  // earlier prefixes are untouched and the guidance is appended.
  // 24: a passing test, lint, typecheck or CI run is one `checks:` line, not verification; verification is evidence
  // from the real surface, listed per deliverable in the `report-templates` skill, and the line names the earlier
  // sentences here it supersedes, so `commands` and `evidence` get their new jobs. Description: 4,921 → 5,585 UTF-8
  // bytes (+105 words), appended after 23's text, so both earlier prefixes still hold.
  // 25: append video file evidence limits and playback/retention guidance; the prior prompt stays an exact prefix.
  // readPrompt's description measures 5,584 → 6,037 UTF-8 bytes and 885 → 958 whitespace-separated words.
  // 26: replace the on-demand tool's obsolete structure/Mermaid authoring guidance with Pele source pictures.
  // Description: 6,037 → 6,332 UTF-8 bytes, 958 → 998 words. The core prompt texts above remain unchanged.
  // 27: append one line: a ticket's done-when check is run before a ready report is recorded, and a refusal returns the
  // command's output end so the same run fixes the cause. Appended after 26, so both earlier prefixes still hold; the
  // description measures 6,332 → 6,550 UTF-8 bytes and 998 → 1,039 words.
  // Keep the decision in the messenger summary and give the Console a separate, short ask.
  // 28 (#703): name the body block keys and the required state and text in the prompt itself, and say an ignored
  // identical Report was already accepted, so the model does not spend a call relearning the shape.
  // 29: append the attachment folder rules: file pictures resolve relative to the Ticket's own directory, the file
  // must exist there, and an existing stored Report keeps its text and pictures. The earlier text stays byte for byte;
  // report.md grows from 4,551 to 5,034 UTF-8 bytes and 676 to 761 words.
  report: "cef819ed875e69d527f1d2ea64e28c5d05ad1b2276ecc7ec19282edc17d97d9d",
  // #694: the Executor's own branch against the other open work, called just before a merge.
  check_overlap: "3992b4c99435f952b6e377dd0fdaf5c57806add45fe36fef0a2c2374e715fe01",
  // #306: Main's questions are records with ids; one call asks several, records an answer given in prose, or withdraws
  // one it no longer needs.
  ask: "055ccf37d2082e36b7069d2bf4b2043eace4a240acd9356524e823a0d4bd4c55",
  // #306: the one list of what is waiting on the person, Main's questions and the Tickets' open ones together.
  read_waiting: "9157efb474339eb00ae877c496f4903342e4f3cbd26cb8a0d23a4bea04c06b4a",
  // #693: durable pending decisions and explicit scoped approvals, linked to Main's questions.
  decide: "ce18ff90ba9ac2234997b080e78084e3bc0fd9092bd6693bd892bcbe158c47df",
  // #693: Main's durable decision ledger, pending requests and active approvals by default with all:true for history.
  read_decisions: "9704efd6d12503fff669b9c29c4c8e34451027fd85aa2e59d666a3841cec21ee",
  // 11: the heartbeat's description now names the optional `note` field too: one tool, and the note's limit is stated
  // where the model writes, so nothing trims a note to fit.
  // Keep findings and decisions as immediate Main-only notes; no new cap or truncation.
  // One progress description replaces the heartbeat/news split and folds stage completions into one report; never
  // scheduled. It measures 1,311 characters.
  // 28 (#703): the tool result says when the next progress report is allowed, and a refused or identical one records
  // nothing, so the prompt tells the model to read the interval before spending a call.
  progress: "bbecb67c92f13b560530977a1a4d080b83970a51fdb97e9fda53bced904d02ee",
};

test("the core's prompt texts are exactly the pinned wording", () => {
  assert.equal(sha(MAIN_PROMPT), PINNED.main);
  assert.equal(sha(builtinExecutorPrompt()), PINNED.executor);
  assert.equal(sha(SELF_CHECK_TEXT), PINNED.selfCheck);
  assert.equal(sha(readPrompt("coding-tools.md")), PINNED.codingTools);
});

// The nudge of the self-check loop and the description Main chooses an Executor by are prompt text like the rest: in a file,
// pinned, and read from that file rather than written beside it.
test("the self-check nudge, the continue and the built-in Executor's description are pinned wording from prompts/", () => {
  assert.equal(sha(NUDGE_TEXT), PINNED.nudge);
  assert.equal(NUDGE_TEXT, readPrompt("self-check-nudge.md"));
  assert.equal(sha(CONTINUE_TEXT), PINNED.continue);
  assert.equal(CONTINUE_TEXT, readPrompt("self-check-continue.md"));
  const extension = createBuiltinExecutor({ workRoot: "/tmp/pivot-test-work", agentHome: "/tmp/pivot-test-home" });
  assert.equal(sha(extension.description), PINNED.executorDescription);
  assert.equal(extension.description, readPrompt("executor-description.md"));
});

test("every prompts/*.md file ends with one newline, has no carriage return and no trailing blank line", () => {
  const dir = new URL("../prompts/", import.meta.url);
  const names = readdirSync(dir).filter((name) => name.endsWith(".md"));
  assert.deepEqual(names.sort(), ["cards.md", "coding-tools.md", "executor-description.md", "executor.md", "main.md", "self-check-continue.md", "self-check-nudge.md", "self-check.md"]);
  for (const name of names) {
    const text = readFileSync(new URL(name, dir), "utf8");
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n"), `${name} ends with exactly one newline`);
    assert.ok(!text.includes("\r"), `${name} has no carriage return`);
  }
});

test("every model-facing tool description is exactly the pinned wording and comes from prompts/tools/", () => {
  const extensions = createCoreExtensions(() => {
    throw new Error("not called");
  }, {} as never);
  type Listed = { name: string; description: string; callers?: readonly string[] };
  const all = [...(extensions.main as unknown as { tools: Listed[] }).tools, ...(extensions.executor as unknown as { tools: Listed[] }).tools];
  // A tool only other tools may call (`shell_job_open`) is never read by a model, so it has no pinned wording.
  const tools = all.filter((tool) => tool.callers === undefined || tool.callers.includes("model"));
  // `read_entry` reads Main's own conversation: an Executor's conversation keeps its own entries, so the tool is Main's
  // alone and the reply line names an entry id only to Main.
  const hands = (role: unknown): string[] => (role as { tools: Listed[] }).tools.map((tool) => tool.name);
  assert.ok(hands(extensions.main).includes("read_entry"));
  assert.ok(!hands(extensions.executor).includes("read_entry"));
  assert.deepEqual(tools.map((tool) => tool.name).sort(), Object.keys(TOOL_PINS).sort());
  for (const tool of tools) assert.equal(sha(tool.description), TOOL_PINS[tool.name], `${tool.name} description`);
  const files = readdirSync(new URL("../prompts/tools/", import.meta.url)).sort();
  assert.deepEqual(files, Object.keys(TOOL_PINS).map((name) => `${name}.md`).sort());
  for (const file of files) {
    const text = readFileSync(new URL(`../prompts/tools/${file}`, import.meta.url), "utf8");
    assert.ok(text.endsWith("\n") && !text.endsWith("\n\n") && !text.includes("\r"), `${file} ends with exactly one newline, no carriage return`);
  }
});

test("final-Report guidance replaces obsolete diagram authoring without inlining templates", () => {
  const text = readPrompt("tools/report.md");
  assert.match(text, /\{type:"pele", source\}/);
  assert.doesNotMatch(text, /sequence\/structure\/mermaid|as a `structure` graph|leave the runtime schema unchanged/);
  assert.match(text, /new `structure` and `mermaid` pictures are refused, while stored ones remain readable/);
  assert.match(text, /read the `report-templates` skill/);
  assert.doesNotMatch(text, /## (Code|Research|Prototype|Plan|Ops) Report/);
});

const CARD_PINS: Record<string, string> = {
  faultMsg: "d16a8b94b9fab77fa8f2141d2ee59bf5cbab56c15bae6c4b491c9205749ec2af",
  faultPlain: "cf6af00618e97b0d97de36d03d335fb77c21899e6f4233110902951bd5b06c59",
  // 02: the triggerRef shape shown to Main dropped the deployment instance (`entry:triggerId`, not
  // `extension:instance:triggerId`); the handover notice's rendered ref text changed, so this pin moved with it.
  handoverNotice: "8b1799ac844d01facd6def69f019944b33dc552a095552239c58b45379d03cf8",
  retryText: "26df74c7b297a610037b01674ce41aa06fe1d59611fbb222ced27f2f47296ca2",
  retryTextNone: "8597c14f0600bead1048c5be244aca70dc23c2ce6af7fedd4059ab9d47812ac7",
  retryFault: "cabe350a092363a5f69e100390713a29ac796a0f4d5ed89d9e472f10a09a2672",
  retrySwitch: "bbb718665251c1772bd78d885d455b1cb08f62fb508ac9291b5ad1a333457712",
  retrySwitchNone: "0faa2f57b91cc453fb6d57893042662ded25383648b699de275ecfedc007d52a",
  // A compaction folded the Ticket's first brief out of an Executor's context; a later Assignment brings it back.
  briefAgain: "ede5cd1219e62f56c0b5aa19501d7427522299a7dece17587a220c293265ef36",
  // 11: executors-choice no longer mentions retry_ticket.
  executorsLine: "a153deba4a6425015e0894a82aeb31b5b6d6cb2876dba433d05b88c3f7ac3647",
  openQuestions: "94d263ab939f8d3351d38e17d5b7b35e5dc29ffdd7ada0aa2cbf3853eeac4a3b",
  // 02: `deliveryText`'s embedded triggerRef shed the deployment instance (`entry:triggerId`), so every pin that
  // renders it through `resumeText` or `answerText` moved with it.
  resumeCompleted: "8e9c208ed83708f0aab14d36ab31fad5db8b2c4939b2c429ca9a524a47257678",
  resumeDropped: "40aed24b52470db4eb8638f66922f79dcb1460fb58808575276a010f418442bb",
  resumeFaulted: "db760ac135540cd114fe370c03f61ca4e93cecc76958b8f2600018a8f8a79481",
  answerText: "83319f89a5a335d30faffda7c810b9778069b6789baf4655cf31346246578b6b",
  // The sentence placed after a mid-transcript instructions update in Main's request (instructions-notice.ts).
  instructionsUpdated: "076a30805f60526b522b1d8241bdcd31fe97bb374b25952b8ac774c787cd257f",
  // The line a Ticket with a workspace adds below its directory's, and the one that replaces it when the worktree fails.
  workspace: "0c76266fbc3733b55757b01efc9348a99ddb142043c1602e55fe14bc07907e2c",
  workspaceFailed: "addb94514629223e68d1d1e9e8908631cba3a236b64461624452d0d9b9e8fc74",
  // 07: the line every Executor's instructions gain naming its own Ticket's directory.
  // 29: appended the attachment folder rule to the work-dir card and named the Ticket's directory beside a git
  // worktree's work directory; the one-argument workDirText for a non-git Ticket changes only by the appended card text
  // (740 UTF-8 bytes).
  workDir: "90ba72c5ed21b7ab867d5fda0d4b1825b11154d45449016a956f1a6505394c67",
  // #140: Core owns the steer. The two reminder hashes live with the reply policy.
  loopSteer: "dd0ec5e41535aeca077e4533ad077c8ada8657aaa86f8803a81e199f19dd21c9",
  // #700: the built-in Executor's own steer card, for a run that repeats the same tool calls.
  loopSteerExecutor: "438236e21dbf400e8f07f2dcd0085d576fac472601a1a78e53a838db337df86b",
  replyLine: "e5a46623a4e5c88494966ad311d19e45bc95e0d54bdf6933265d238fe7b28afc",
  // A reply that names the entry id of Pivot's own message: Main's card says which entry to read, naming it a conversation
  // entry so it cannot be read as the source instance's key in `message <entry>:<messageId>`. The Executor's delivery of
  // the same reply is `deliveryReply` above, byte for byte: it has no `read_entry` to use the id with.
  replyLineEntry: "ed260800bb6ee958cd34d8e152278db7e03d611fec4e827dafca93357981b725",
  deliveryReply: "4e67795bbb509ed6c5b0b8592cf97b770db5e54234b1919bc6ad746eb89c85f4",
  // A delivery with Main's context and a quoted earlier message, live and resumed: the person's words, then Main's
  // reading marked as Main's, then the rule that the person's words win.
  deliveryContext: "a57f69957d64520dec6aaf59bdeaf7cc2fbbd67825e2e1b67810197e08298df0",
  resumeContext: "8ee46b133c915b112c601a23d07221af12105b46df8a2640b87d8de2063da574",
  // #692: Main's own message to a Ticket, live and reopening: the Executor reads that Main wrote it, not the person,
  // and the rule that the person's words still win.
  mainNote: "ce5b5a00119e476f154ca80a0b988c2dde694f0c9c9509b7b9c9a04a3660e06a",
  mainResume: "8117ed1d8567f3ecdd50d105a9836861829e107a8cb91de77c609288fb840afb",
  // #306: what a trigger card adds about Main's own questions: the ones this message answered by id, the ambiguity of a
  // message that names none while several are open, and what still waits.
  questionAnswered: "e9c19437a784c8a8baffb8afde78cc674bf11c898adc09f2310c91f77ae927e1",
  questionAmbiguous: "598be20a7ac3434dc9f31802f0f3ca62f2438775ee27210c61330c064ac21cd4",
  questionOpen: "5055384f4a549fff1d217dd04829db0ec931c1fec453c50fbdab3a8559b2faef",
};

test("the cards and notices Main and Executors read are exactly the pinned wording, with their values filled in", () => {
  const trigger = { source: { entry: "p" }, triggerId: "t1", threadKeys: ["p:thread"], author: { id: "u1", name: "Ann" }, text: "hello there", addressed: true, receivedAt: 0, raw: {} } as never;
  const questions = [{ id: "q1", text: "which  file?" }, { id: "q2", text: "ok?" }];
  const earlier = { ...(trigger as object), triggerId: "t0", text: "add a header row" } as never;
  const reply = { ...(trigger as object), replyTo: { messageId: "t0", author: { id: "bot", name: "Pivot" }, text: "Shall I?", fromPivot: true } } as never;
  const replyEntry = { ...(trigger as object), replyTo: { messageId: "t0", entryId: 4321, author: { id: "bot", name: "Pivot" }, text: "Shall I?", fromPivot: true } } as never;
  const rendered: Record<string, string> = {
    faultMsg: messages.faultText("abc", "p:thread", "Title"),
    faultPlain: messages.faultText("abc", "p:thread", "Title", false),
    handoverNotice: messages.handoverNoticeText(trigger, "abc", "it fits"),
    retryText: messages.retryText({ text: "boom" }),
    retryTextNone: messages.retryText(undefined),
    retryFault: messages.retryFaultText(),
    retrySwitch: messages.retrySwitchText("do x", "it failed"),
    retrySwitchNone: messages.retrySwitchText("do x", undefined),
    briefAgain: messages.briefAgainText("the original request", "fix it"),
    executorsLine: messages.executorsLine([{ id: "a", description: "first" }, { id: "b", description: "second" }], "b"),
    openQuestions: messages.openQuestionsLine(questions),
    resumeCompleted: messages.resumeText(trigger, "completed"),
    resumeDropped: messages.resumeText(trigger, "dropped"),
    resumeFaulted: messages.resumeText(trigger, "faulted"),
    answerText: messages.answerText(trigger, questions),
    instructionsUpdated: messages.instructionsUpdatedText(),
    workDir: messages.workDirText("/agent/tickets/abc123"),
    workspace: messages.workspaceText("/src/repo", "pivot/x-abc", "origin/dev"),
    workspaceFailed: messages.workspaceFailedText("/src/repo", "fetch failed"),
    loopSteer: messages.loopSteerText(["read_tickets"], 3),
    loopSteerExecutor: messages.loopSteerText(["read"], 8, "loop-steer-executor"),
    // The reply a person's message points at, on Main's card and in an Executor's delivery.
    replyLine: messages.replyLine(reply)!,
    replyLineEntry: messages.replyLine(replyEntry)!,
    deliveryReply: messages.deliveryText(reply),
    deliveryContext: messages.deliveryText(trigger, { context: "They want the header row too.", pointsAt: earlier }),
    resumeContext: messages.resumeText(trigger, "completed", { context: "Both reviews, not a release." }),
    mainNote: messages.mainNoteText("main:5:3", "the branch is fixed; its reports are in the folder"),
    mainResume: messages.mainResumeText("main:5:3", "the branch is fixed; its reports are in the folder", "completed"),
    questionAnswered: messages.mainQuestionLines({ answered: questions, open: [], ambiguous: false }).join("\n"),
    questionAmbiguous: messages.mainQuestionLines({ answered: [], open: questions, ambiguous: true }).join("\n"),
    questionOpen: messages.mainQuestionLines({ answered: [], open: questions, ambiguous: false }).join("\n"),
  };
  for (const [name, text] of Object.entries(rendered)) assert.equal(sha(text), CARD_PINS[name], name);
});

test("parseSections keys each section by its heading and trims the text; a repeated or empty section fails", () => {
  assert.deepEqual(parseSections("## a\n one \n\n## b\ntwo\nlines\n", "x.md"), { a: "one", b: "two\nlines" });
  assert.throws(() => parseSections("## a\none\n## a\ntwo\n", "x.md"), /appears twice/);
  assert.throws(() => parseSections("## a\n\n## b\ntwo\n", "x.md"), /is empty/);
});

test("cards.md loads with the twenty-eight sections the messages use", () => {
  assert.equal(Object.keys(readSections("cards.md")).length, 28);
  assert.throws(() => readSections("no-such-file.md"));
});
