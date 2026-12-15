// The three tools Main calls. They are one surface of the same entry that fires (`schedule.ts`): the tools write the
// store, the look reads it, and either sees the other's change because both go through the core's store (C1).
//
// Main is the only caller: `scope: "main"` keeps them out of every Executor's bundle, so an Executor cannot set itself a
// schedule and ask for a follow-up in thirty minutes. A fire is not an approval either: nothing here merges, deploys or
// publishes. It starts a Ticket only when the person's own brief asked it to (`mayStart`, #692), and every other fire
// only wakes Main or the one Ticket it targets.
import { readFileSync } from "node:fs";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { bool, int, lit, obj, opt, str, union } from "@earendil-works/pi-schema";
import type { AgentAPI, Clock, ExtensionStore, ThreadKey } from "@pivot/extension-api";
import { DEFAULT_SCHEDULE_CONFIG, type ScheduleConfig } from "./config.ts";
import { nextDueAfter } from "./next-due.ts";
import { describe, parseWhen, SCHEDULE_SHAPES } from "./parse.ts";
import { commitScheduleState, readScheduleState, scheduleOf, ScheduleVersionError, withItem, type ScheduleItem, type ScheduleState, type ScheduleTarget } from "./store.ts";
import { wallClock } from "./zone.ts";

/** The parts of the entry both surfaces share: its identity, its clock, its settings and the store the Source was given. */
export interface ScheduleRuntime {
  readonly entry: string;
  // The deployment's zone; an item stores the zone it was made in.
  readonly timeZone: string;
  readonly clock: Clock;
  readonly notifyThread?: ThreadKey;
  readonly config: ScheduleConfig;
  // Set by the Source's `start`: the same store the look writes. Absent before the entry starts, and a tool refuses then
  // rather than inventing a second place to keep schedules.
  store?: ExtensionStore;
}

/** The store the entry's two surfaces share, or a refusal that says why there is none. */
export function storeOf(runtime: ScheduleRuntime): ExtensionStore {
  if (runtime.store === undefined) throw new Error("the schedule entry is not running yet, so nothing can be scheduled");
  return runtime.store;
}

// What the model reads before calling each tool lives in ../prompts/tools/ so it can be tuned as prose; it is this
// extension's own asset, read once at load. One trailing newline is the file's, not the text's.
const actionOf = (name: string): string => readFileSync(new URL(`../prompts/tools/${name}.md`, import.meta.url), "utf8").replace(/\n$/, "");
const SET_ACTION = actionOf("schedule_set");
const LIST_ACTION = actionOf("schedule_list");
const CANCEL_ACTION = actionOf("schedule_cancel");

const json = (data: unknown): { output: { type: "text"; text: string }[] } => ({ output: [{ type: "text", text: JSON.stringify(data) }] });

const nowText = (runtime: ScheduleRuntime): string => wallClock(runtime.clock.now(), runtime.timeZone);

// The next `count` slots of a schedule, in its own zone's wall clock (`YYYY-MM-DD HH:MM`): what a person checks before
// saying yes, and the same reading the fire's own `next:` line carries.
function upcomingOf(item: ScheduleItem, count: number): string[] {
  if (item.state !== "active") return [];
  const rendered: string[] = [];
  let slot: number | undefined = item.nextDueMs;
  for (let step = 0; step < count && slot !== undefined; step += 1) {
    rendered.push(wallClock(slot, item.zone === "" ? "UTC" : item.zone));
    slot = nextDueAfter(item.rule, item.zone, slot);
  }
  return rendered;
}

// Rounds that did not fire, by reason: why a Ticket did not hear from a schedule is answerable from the list alone.
function skippedOf(item: ScheduleItem): { skipped: { stale: number; busy: number; capped: number } } | Record<string, never> {
  const skipped = { stale: item.skippedStale ?? 0, busy: item.skippedBusy ?? 0, capped: item.skippedCapped ?? 0 };
  return skipped.stale + skipped.busy + skipped.capped === 0 ? {} : { skipped };
}

// The name a person reads: theirs, else the brief's first line cut to the limit.
function nameOf(name: string | undefined, brief: string, maxChars: number): string {
  if (name !== undefined && name.trim() !== "") return name.trim().slice(0, maxChars);
  const firstLine = brief.split("\n")[0] ?? brief;
  return firstLine.trim().slice(0, Math.min(60, maxChars));
}

// The same rule, target and brief the person already set: a second identical request is the same schedule, not a second
// one. A different brief at the same time and target is a schedule of its own, never the old brief's record given the
// new brief's permission (#692 review).
function sameSchedule(item: ScheduleItem, rule: ScheduleItem["rule"], target: ScheduleTarget, brief: string): boolean {
  return (
    item.state !== "ended" &&
    JSON.stringify(item.rule) === JSON.stringify(rule) &&
    JSON.stringify(item.target) === JSON.stringify(target) &&
    item.brief === brief
  );
}

function targetOf(ticketId: string | undefined): ScheduleTarget {
  return ticketId === undefined || ticketId.trim() === "" ? { kind: "main" } : { kind: "ticket", ticketId: ticketId.trim() };
}

// The standing permission to start Tickets, as the store keeps it: `mayStart: true` or no such field at all (a store
// value may not carry an `undefined` key).
function withMayStart(item: ScheduleItem, mayStart: boolean): ScheduleItem {
  const { mayStart: _mayStart, ...rest } = item;
  return mayStart ? { ...rest, mayStart: true } : rest;
}

function refusal(reason: string, extra: Record<string, unknown> = {}) {
  return json({ ok: false, reason, ...extra });
}

function explainVersionMismatch<Args>(execute: (args: Args) => Promise<ReturnType<typeof refusal>>) {
  return async (args: Args) => {
    try {
      return await execute(args);
    } catch (error) {
      if (error instanceof ScheduleVersionError) return refusal(error.message);
      throw error;
    }
  };
}

/** What a person reads when the entry already holds as many schedules as it may. */
function full(state: ScheduleState, max: number): ReturnType<typeof refusal> | undefined {
  const active = state.items.filter((item) => item.state !== "ended").length;
  if (active < max) return undefined;
  return refusal(`this entry already holds ${active} schedules, which is its limit (${max})`, { limit: max, current: active, shapes: [] });
}

/** The three tools Main calls (`schedule_set`, `schedule_list`, `schedule_cancel`), over the entry's own store. */
export function scheduleTools(runtime: ScheduleRuntime): AgentAPI {
  const suffix = runtime.entry === "schedule" ? "" : `_${runtime.entry}`;
  const config = runtime.config;
  const set = defineTool({
    name: `schedule_set${suffix}`,
    description: `Create or change one schedule of the schedule entry "${runtime.entry}".

${SET_ACTION}`,
    parameters: obj({
      when: opt(str({ minLength: 1, description: "The time in the person's words. Required when id is absent." })),
      brief: opt(str({ minLength: 1, description: "One paragraph the fired Ticket or Main reads: what to do when the time comes. Required when id is absent." })),
      ticketId: opt(str({ description: "The Ticket to wake. Omit to wake Main instead." })),
      name: opt(str({ minLength: 1, description: `What the person calls it, up to ${config.nameMaxChars} characters. Default: the brief's first line.` })),
      zone: opt(str({ minLength: 1, description: `The IANA zone the words are read in. Default: the deployment's zone (${runtime.timeZone}).` })),
      mayStart: opt(bool({ description: "Set true only when the person's own instruction says this time should start Tickets (their standing brief asks for work to be done). A fire of such a schedule may call create_ticket; without it one only wakes Main or an existing Ticket. Never for merging, deploying or publishing." })),
      id: opt(str({ minLength: 1, description: "An existing schedule to replace, pause or resume. An unknown id is refused." })),
      state: opt(union([lit("active"), lit("paused")], { description: "With id: pause the schedule, or resume it from the next slot after now." })),
    }),
    execute: explainVersionMismatch(async (args) => {
      const store = storeOf(runtime);
      const now = runtime.clock.now();
      const zone = args.zone ?? runtime.timeZone;
      if (args.id !== undefined) {
        let answer: unknown;
        await commitScheduleState(store, (current) => {
          const found = scheduleOf(current, args.id as string);
          if (found === undefined) {
            answer = refusal(`no schedule ${String(args.id)} exists`, { shapes: [] });
            return current;
          }
          if (args.state === undefined && args.when === undefined && args.brief === undefined && args.mayStart === undefined) {
            answer = refusal("with id, set state (active or paused), or give when/brief to replace the rule", { shapes: SCHEDULE_SHAPES });
            return current;
          }
          const editZone = args.zone ?? found.zone;
          const parsed = args.when === undefined ? undefined : parseWhen(args.when, { now, zone: editZone, minIntervalMs: config.minIntervalMs, oneShotMaxLeadMs: config.maxLeadDays * 86_400_000 });
          if (parsed !== undefined && !parsed.ok) {
            answer = refusal(parsed.reason, { shapes: parsed.shapes });
            return current;
          }
          const rule = parsed?.ok === true ? parsed.rule : found.rule;
          const state = args.state ?? (found.state === "ended" ? "active" : found.state);
          const nextDueMs =
            parsed?.ok === true ? parsed.nextDueMs : found.state === "active" ? found.nextDueMs : nextSlotAfter(rule, found.zone, now);
          // A state change drops the reasons that belonged to the old one: a resumed schedule is neither paused nor ended,
          // and a store value may not carry an `undefined` key at all.
          const { pauseReason: _paused, endReason: _ended, ...rest } = found;
          const clean: ScheduleItem = {
            ...rest,
            ...(parsed?.ok === true ? { rule, zone: editZone, request: args.when ?? found.request } : {}),
            ...(args.brief === undefined ? {} : { brief: args.brief }),
            ...(args.name === undefined ? {} : { name: nameOf(args.name, found.brief, config.nameMaxChars) }),
            ...(args.ticketId === undefined ? {} : { target: targetOf(args.ticketId) }),
            state,
            ...(state === "paused" ? { pauseReason: "person" as const } : {}),
            nextDueMs,
            updatedAt: now,
          };
          const permitted = args.mayStart === undefined ? clean : withMayStart(clean, args.mayStart);
          answer = json({
            id: permitted.id,
            name: permitted.name,
            rule: { kind: permitted.rule.kind, text: describe(permitted.rule), zone: permitted.zone },
            target: permitted.target,
            mayStart: permitted.mayStart === true,
            next: upcomingOf(permitted, 3),
            state: permitted.state,
            existing: false,
          });
          return withItem(current, permitted);
        });
        return answer as { output: { type: "text"; text: string }[] };
      }

      if (args.when === undefined || args.brief === undefined) {
        return refusal("a new schedule needs both `when` (the person's words for the time) and `brief` (what to do then)", { shapes: SCHEDULE_SHAPES });
      }
      if (args.brief.length > config.briefMaxChars) {
        return refusal(`the brief is longer than ${config.briefMaxChars} characters`, { limit: config.briefMaxChars, shapes: [] });
      }
      const parsed = parseWhen(args.when, { now, zone, minIntervalMs: config.minIntervalMs, oneShotMaxLeadMs: config.maxLeadDays * 86_400_000 });
      if (!parsed.ok) return refusal(parsed.reason, { shapes: parsed.shapes });
      const target = targetOf(args.ticketId);

      let answer: unknown;
      await commitScheduleState(store, (current) => {
        const over = full(current, config.maxSchedules);
        if (over !== undefined) {
          answer = over;
          return current;
        }
        const twin = current.items.find((item) => sameSchedule(item, parsed.rule, target, args.brief as string));
        if (twin !== undefined) {
          // The same rule and target again: the same schedule, with the permission this call states when it states one.
          const permitted = args.mayStart === undefined ? twin : withMayStart(twin, args.mayStart);
          answer = json({
            id: permitted.id,
            name: permitted.name,
            rule: { kind: permitted.rule.kind, text: describe(permitted.rule), zone: permitted.zone },
            target: permitted.target,
            mayStart: permitted.mayStart === true,
            next: upcomingOf(permitted, 3),
            state: permitted.state,
            existing: true,
          });
          return permitted === twin ? current : withItem(current, { ...permitted, updatedAt: now });
        }
        const id = `s${current.seq + 1}`;
        const item: ScheduleItem = {
          id,
          name: nameOf(args.name, args.brief as string, config.nameMaxChars),
          request: args.when as string,
          rule: parsed.rule,
          zone,
          brief: args.brief as string,
          target,
          ...(args.mayStart === true ? { mayStart: true as const } : {}),
          state: "active",
          nextDueMs: parsed.nextDueMs,
          failures: 0,
          createdAt: now,
          updatedAt: now,
        };
        answer = json({
          id,
          name: item.name,
          rule: { kind: item.rule.kind, text: describe(item.rule), zone: item.zone },
          target: item.target,
          mayStart: item.mayStart === true,
          next: upcomingOf(item, 3),
          state: item.state,
          existing: false,
        });
        return { ...withItem(current, item), seq: current.seq + 1 };
      });
      return answer as { output: { type: "text"; text: string }[] };
    }),
  });

  const list = defineTool({
    name: `schedule_list${suffix}`,
    description: `List the schedules of the schedule entry "${runtime.entry}".

${LIST_ACTION}`,
    parameters: obj({
      include: opt(union([lit("active"), lit("all")], { description: "active only (the default), or every schedule including paused and ended ones." })),
      limit: opt(int({ minimum: 1, maximum: 100, description: "How many to list. Default 20." })),
    }),
    execute: explainVersionMismatch(async (args) => {
      const state = await readScheduleState(storeOf(runtime));
      const include = args.include ?? "active";
      const limit = args.limit ?? 20;
      const chosen = state.items.filter((item) => include === "all" || item.state === "active").slice(0, limit);
      return json({
        now: nowText(runtime),
        schedules: chosen.map((item) => ({
          id: item.id,
          name: item.name,
          ruleText: `${describe(item.rule)} ${item.zone}`,
          target: item.target,
          mayStart: item.mayStart === true,
          state: item.state,
          ...(item.pauseReason === undefined ? {} : { pauseReason: item.pauseReason }),
          ...(item.endReason === undefined ? {} : { endReason: item.endReason }),
          ...(item.state === "active" ? { next: upcomingOf(item, 1)[0] } : {}),
          ...skippedOf(item),
          ...(item.lastResult === undefined
            ? {}
            : {
                last: {
                  at: wallClock(item.lastResult.atMs, item.zone),
                  result: item.lastResult.kind,
                  ...(item.lastResult.why === undefined ? {} : { why: item.lastResult.why }),
                  missed: item.lastResult.missed,
                  lateMs: item.lastResult.lateMs,
                },
              }),
          consecutiveFailures: item.failures,
        })),
      });
    }),
  });

  const cancel = defineTool({
    name: `schedule_cancel${suffix}`,
    description: `Cancel one schedule of the schedule entry "${runtime.entry}" for good.

${CANCEL_ACTION}`,
    parameters: obj({ id: str({ minLength: 1, description: "The schedule to cancel, as schedule_list shows it." }) }),
    execute: explainVersionMismatch(async (args) => {
      let answer: unknown;
      await commitScheduleState(storeOf(runtime), (current) => {
        const found = scheduleOf(current, args.id);
        if (found === undefined) {
          answer = refusal(`no schedule ${args.id} exists`, { shapes: [] });
          return current;
        }
        const ended: ScheduleItem = { ...found, state: "ended", endReason: "cancelled", updatedAt: runtime.clock.now() };
        answer = json({
          id: ended.id,
          state: ended.state,
          endReason: ended.endReason,
          ...(ended.lastResult === undefined ? {} : { last: { at: wallClock(ended.lastResult.atMs, ended.zone), result: ended.lastResult.kind } }),
        });
        return withItem(current, ended);
      });
      return answer as { output: { type: "text"; text: string }[] };
    }),
  });

  return {
    kind: "agent",
    scope: "main",
    durable: defineExtension({ name: `pivot.schedule.tools.${runtime.entry}`, tools: [set, list, cancel] }),
  };
}

/** The first slot after `now` for a rule that is being resumed: nothing is caught up on a resume. */
function nextSlotAfter(rule: ScheduleItem["rule"], zone: string, now: number): number {
  if (rule.kind === "once") return rule.atMs;
  const after = nextDueAfter(rule, zone, now - 1);
  return after ?? now + DEFAULT_SCHEDULE_CONFIG.tickMs;
}
