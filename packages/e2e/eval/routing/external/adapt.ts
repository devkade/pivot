#!/usr/bin/env node
// Turns public dialogue and intent datasets into routing Scenes, then checks that the existing routing harness accepts
// them: the policy that does what the label says must score clean, and a policy that always delivers to the first Ticket
// must not. Offline, no model, no network once the data is downloaded (fetch.sh).
//
//   ./fetch.sh && node adapt.ts [data-dir] [--n 40] [--seed 1] [--out scenes.json]
//
// The labels are derived, not annotated for Pivot. CLINC150 has no tasks, so "same intent" stands in for "same Ticket".
// MultiWOZ has real frames: the service whose active_intent is set names the task a user turn belongs to.
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { classify } from "../classify.ts";
import type { PolicyAction, Scene, SceneTicket } from "../scenes.ts";
import { scoreRun, summarize } from "../score.ts";
import { runWorld } from "../world.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { n: { type: "string", default: "40" }, seed: { type: "string", default: "1" }, out: { type: "string" } },
});
const dir = positionals[0] ?? join(tmpdir(), "pivot-external-routing");
const N = Number(values.n);

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = rng(Number(values.seed));
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const shuffle = <T,>(xs: readonly T[]): T[] => xs.map((x) => [rand(), x] as const).sort((a, b) => a[0] - b[0]).map((p) => p[1]);
const open = (name: string, title: string, thread: string): SceneTicket => ({ name, stage: "open", title, thread });
const clip = (s: string): string => (s.length > 80 ? `${s.slice(0, 77)}...` : s);

type Pair = readonly [string, string];
function clinc(): Scene[] {
  const d = JSON.parse(readFileSync(join(dir, "clinc.json"), "utf8")) as Record<string, Pair[]>;
  const byIntent = new Map<string, string[]>();
  for (const [text, intent] of d.train!) byIntent.set(intent, [...(byIntent.get(intent) ?? []), text]);
  const testBy = new Map<string, string[]>();
  for (const [text, intent] of d.test!) testBy.set(intent, [...(testBy.get(intent) ?? []), text]);
  const intents = [...byIntent.keys()].filter((i) => testBy.has(i));
  const scenes: Scene[] = [];
  for (let i = 0; i < N; i++) {
    const [a, b, c] = shuffle(intents);
    const tA = open("A", clip(pick(byIntent.get(a!)!)), "t-A");
    const tB = open("B", clip(pick(byIntent.get(b!)!)), "t-B");
    // The target is always A, so the order the Main Session sees must not be A first every time.
    const shown = rand() < 0.5 ? [tA, tB] : [tB, tA];
    scenes.push({ id: `CL-F${i}`, category: "follow-up", title: `CLINC same intent as Ticket A (${a})`, tickets: shown,
      message: { text: pick(testBy.get(a!)!), inThread: "t-A", addressed: false, links: [] },
      expect: { accept: ["deliver:A"], forbid: ["deliver:B", "create"], attach: "free" } });
    scenes.push({ id: `CL-N${i}`, category: "follow-up", title: `CLINC new intent (${c}) with two unrelated open Tickets`, tickets: shown,
      message: { text: pick(testBy.get(c!)!), inThread: "t-A", addressed: true, links: [] },
      expect: { accept: ["create"], forbid: ["deliver:A", "deliver:B"], attach: "free" } });
    scenes.push({ id: `CL-O${i}`, category: "no-wake", title: "CLINC out-of-scope, unaddressed", tickets: [tA],
      message: { text: pick(d.oos_test!)[0], inThread: "t-A", addressed: false, links: [] },
      expect: { accept: ["reply", "silent"], forbid: ["deliver:*", "create"], attach: "free" } });
  }
  return scenes;
}

interface MwFrame { service: string; slots?: unknown[]; state?: { active_intent?: string; requested_slots?: string[] } }
interface MwTurn { speaker: string; utterance: string; frames: MwFrame[] }
interface MwDialogue { dialogue_id: string; services: string[]; turns: MwTurn[] }
function multiwoz(): Scene[] {
  const dialogues = (["dev", "test"] as const).flatMap((s) => JSON.parse(readFileSync(join(dir, `mw-${s}-001.json`), "utf8")) as MwDialogue[]);
  const scenes: Scene[] = [];
  for (const dlg of shuffle(dialogues)) {
    if (scenes.length >= N) break;
    const first = new Map<string, string>();
    const later: { service: string; text: string; back: boolean }[] = [];
    let previous = "";
    for (const t of dlg.turns) {
      if (t.speaker !== "USER") continue;
      // A turn counts only when its frame carries content (a slot mention or a request), which drops "thank you, goodbye".
      const live = t.frames.filter((f) => (f.state?.active_intent ?? "NONE") !== "NONE" && ((f.slots?.length ?? 0) > 0 || (f.state?.requested_slots?.length ?? 0) > 0)).map((f) => f.service);
      if (live.length !== 1) continue;
      const svc = live[0]!;
      if (!first.has(svc)) first.set(svc, t.utterance);
      else if (first.size >= 2 && t.utterance.split(/\s+/).length >= 4) later.push({ service: svc, text: t.utterance, back: previous !== "" && previous !== svc });
      previous = svc;
    }
    // A user who returns to an earlier task is the hard case: keep dialogues that have one, and pick it.
    const returns = later.filter((l) => l.back);
    if (first.size < 2 || returns.length === 0) continue;
    const order = shuffle([...first.keys()]);
    const names = new Map(order.map((s, i) => [s, String.fromCharCode(65 + i)] as const));
    const tickets = order.map((s) => open(names.get(s)!, clip(first.get(s)!), "t-1"));
    const m = pick(returns);
    const target = names.get(m.service)!;
    const others = [...names.values()].filter((n) => n !== target).map((n) => `deliver:${n}`);
    scenes.push({ id: `MW-${dlg.dialogue_id.replace(".json", "")}`, category: "follow-up", title: `MultiWOZ ${[...first.keys()].join("+")}, user returns to ${m.service}`,
      tickets, message: { text: m.text, inThread: "t-1", addressed: false, links: [] },
      expect: { accept: [`deliver:${target}`], forbid: [...others, "create"], attach: "free" } });
  }
  return scenes;
}

const policyOf = (scene: Scene): PolicyAction[] => {
  const t = scene.expect.accept[0]!;
  if (t.startsWith("deliver:")) return [{ kind: "deliver", ticket: t.slice(8), attach: false }, { kind: "reply" }];
  if (t === "create") return [{ kind: "create" }];
  return [{ kind: t === "reply" ? "reply" : "silent" }];
};
const wrongPolicy = (scene: Scene): PolicyAction[] => [{ kind: "deliver", ticket: scene.tickets[0]!.name, attach: true }, { kind: "reply" }];

function run(scenes: readonly Scene[], policy: (s: Scene) => PolicyAction[]) {
  const scores = scenes.map((scene) => {
    const obs = runWorld(scene, policy(scene));
    return scoreRun(scene, classify(obs), obs);
  });
  return summarize(scores);
}

const sets: [string, Scene[]][] = [["clinc", clinc()], ["multiwoz", multiwoz()]];
let bad = 0;
for (const [name, scenes] of sets) {
  const known = run(scenes, policyOf);
  const wrong = run(scenes, wrongPolicy);
  const ok = known.accept.p === 1 && known.forbid.k === 0 && wrong.accept.p !== null && wrong.accept.p < 1;
  if (!ok) bad++;
  console.log(`${name}: ${scenes.length} scenes | label-following policy accept ${known.accept.k}/${known.accept.n}, forbid ${known.forbid.k}/${known.forbid.n} | always-first-ticket policy accept ${wrong.accept.k}/${wrong.accept.n}, forbid ${wrong.forbid.k}/${wrong.forbid.n} | ${ok ? "ok" : "FAIL"}`);
}
if (values.out) writeFileSync(values.out, JSON.stringify(sets.flatMap(([, s]) => s), null, 1));
process.exit(bad === 0 ? 0 : 1);
