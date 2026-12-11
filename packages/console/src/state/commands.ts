// The composer's slash commands, after Pi's interactive mode: a draft that starts with `/name` runs the command and is
// never sent to anyone. One entry in COMMANDS adds a command; the menu, /help and the parser read only this list.
// The menu's state is plain data here (typedMenu, menuKey), so the keys it answers are tested without a page.

import { matchesShortcut } from "./shortcuts.ts";
import { pickModel, pickThinking } from "./actions/agent.ts";
import { clearSession } from "./actions/clear.ts";
import { compact } from "./actions/compaction.ts";
import type { Context } from "./actions/context.ts";
import { addEcho } from "./actions/echo.ts";
import { copyLast, showSession } from "./actions/session.ts";
import type { EchoStart, View } from "./types.ts";

export interface Command {
  /** Typed after the slash. */
  readonly name: string;
  /** What may follow the name, as the menu shows it; absent, the command takes nothing and choosing it runs it. */
  readonly args?: string;
  /** One line, in the menu and in /help. */
  readonly summary: string;
  /** More the menu shows under the highlighted row, for the conversation open (what it costs). */
  readonly note?: (view: View) => string;
  /** The only view it can act on; anywhere else it is refused as an unknown name is, and the draft stays. */
  readonly onlyIn?: "main";
  /** Runs it in the conversation `view` shows; `args` is what followed the name, `start` places its lines. */
  readonly run: (ctx: Context, view: View, args: string, start: EchoStart) => unknown;
}

/** What compacting costs, as a person deciding should hear it. Main's summary is built without a model; an Executor's is one model call. */
export function costWords(view: View): string {
  return view.kind === "main"
    ? "Main의 요약은 모델 없이 Ticket 상태로 만듭니다. 다음 응답이 줄어든 앞부분을 한 번 새로 캐시하고(수십 센트 이하), 그 뒤 응답마다 다시 읽는 비용이 크게 줄어듭니다."
    : "요약 모델이 압축할 앞부분을 캐시 없이 한 번 읽습니다(Opus 5.5로 80만 토큰이면 약 $3). 그 뒤 응답마다 다시 읽는 비용이 크게 줄어듭니다.";
}

export const COMMANDS: readonly Command[] = [
  { name: "compact", args: "[남길 내용]", summary: "이 대화를 지금 요약해 줄입니다", note: costWords, run: (ctx, view, args, start) => compact(ctx, view, args, start) },
  { name: "clear", onlyIn: "main", summary: "Main의 세션을 처음처럼 비웁니다. 대화 기록과 Ticket은 남습니다", run: (ctx, view) => clearSession(ctx, view) },
  { name: "model", args: "[provider/model]", summary: "모델을 고릅니다. 이름을 붙이면 바로 바꿉니다", run: (ctx, view, args) => pickModel(ctx, view, args) },
  { name: "thinking", args: "[수준]", summary: "사고 수준을 고릅니다. 수준을 붙이면 바로 바꿉니다", run: (ctx, view, args) => pickThinking(ctx, view, args) },
  { name: "copy", summary: "마지막 답을 클립보드에 복사합니다", run: (ctx, view) => copyLast(ctx, view) },
  { name: "session", summary: "이 대화의 모델, 메시지 수, 토큰과 비용을 봅니다", run: (ctx, view, _args, start) => showSession(ctx, view, start) },
  { name: "help", summary: "명령 목록을 봅니다", run: (ctx, view, _args, start) => addEcho(ctx, view, { ...start, kind: "help" }) },
];

export type Parsed = { readonly kind: "command"; readonly command: Command; readonly args: string } | { readonly kind: "unknown"; readonly name: string } | { readonly kind: "message" };

/**
 * A draft whose first word is a slash and a name: a command, or an unknown one, which is refused rather than sent. A
 * path (`/tmp/notes.md`), a lone slash or a leading space keeps it a message.
 */
export function parseCommand(text: string): Parsed {
  const match = /^\/([a-z][\w-]*)(?:\s+([\s\S]*))?$/i.exec(text.trimEnd());
  if (match === null) return { kind: "message" };
  const name = (match[1] ?? "").toLowerCase();
  const command = COMMANDS.find((each) => each.name === name);
  return command === undefined ? { kind: "unknown", name } : { kind: "command", command, args: match[2] ?? "" };
}

/** The commands `query` finds: names it starts, then names that hold it, then summaries that hold it; registry order within each. */
export function matchCommands(query: string): readonly Command[] {
  const q = query.toLowerCase();
  const rank = (command: Command): number => (command.name.startsWith(q) ? 0 : command.name.includes(q) ? 1 : command.summary.toLowerCase().includes(q) ? 2 : 3);
  return COMMANDS.filter((command) => rank(command) < 3).sort((a, b) => rank(a) - rank(b));
}

/** The menu of one composer: the draft it read, the highlighted row, and the draft Escape closed it on. */
export interface Menu {
  readonly text: string;
  readonly active: number;
  readonly dismissed: string | undefined;
}

export const closedMenu: Menu = { text: "", active: 0, dismissed: undefined };

/** The menu after the draft became `text`: a changed draft starts the highlight over and undoes an Escape. */
export function typedMenu(menu: Menu, text: string): Menu {
  return text === menu.text ? menu : { text, active: 0, dismissed: undefined };
}

/** The rows the menu shows (empty: it says nothing matches), or undefined while it is closed. */
export function menuOptions(menu: Menu): readonly Command[] | undefined {
  const typing = /^\/(\S*)$/.exec(menu.text);
  if (typing === null || menu.text === menu.dismissed) return undefined;
  return matchCommands(typing[1] ?? "");
}

/** What choosing `command` puts in the draft: a space after a name that takes words, so they can follow. */
export const choiceText = (command: Command): string => `/${command.name}${command.args === undefined ? "" : " "}`;

interface MenuStep {
  readonly menu: Menu;
  /** A command was chosen: put its text in the draft, and run it when `run` (Enter on one that takes nothing). */
  readonly choose?: { readonly command: Command; readonly run: boolean };
}

/** What `key` does to an open menu, or undefined when the menu leaves the key to the composer. */
export function menuKey(menu: Menu, key: string): MenuStep | undefined {
  const options = menuOptions(menu);
  if (options === undefined) return undefined;
  if (matchesShortcut("slash-close", { key })) return { menu: { ...menu, dismissed: menu.text } };
  const count = options.length;
  if (count === 0) return undefined;
  if (matchesShortcut("slash-move", { key }) && key === "ArrowDown") return { menu: { ...menu, active: (menu.active + 1) % count } };
  if (matchesShortcut("slash-move", { key }) && key === "ArrowUp") return { menu: { ...menu, active: (menu.active - 1 + count) % count } };
  const command = options[Math.min(menu.active, count - 1)];
  if (command === undefined) return undefined;
  if (matchesShortcut("slash-insert", { key })) return { menu, choose: { command, run: false } };
  if (matchesShortcut("slash-choose", { key })) return { menu, choose: { command, run: command.args === undefined } };
  return undefined;
}
