// The slash-command menu over the composer, after T3 Code's composer menu and Pi's editor: `/` at the start of the draft
// lists the commands, what is typed after it filters them, ↑ ↓ move, Tab puts the highlighted one in the draft, Enter
// does too (and runs one that takes no words), Escape closes it. Its state is the plain `Menu` of state/commands.ts.

import { ignoredKey, matchesShortcut } from "../state/shortcuts.ts";
import { type RefObject, useId, useLayoutEffect, useRef, useState } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { entriesOfView } from "../state/actions/index.ts";
import { choiceText, type Command, closedMenu, type Menu, menuKey, menuOptions, typedMenu } from "../state/commands.ts";
import { buildRows } from "../state/rows.ts";
import { MAIN, viewKey } from "../state/store.ts";
import type { View } from "../state/types.ts";
import { isSendKey } from "./shortcuts.ts";

const MONO = "font-mono text-xs leading-auto";

function Option({ id, command, view, active, onHover, onChoose }: {
  readonly id: string;
  readonly command: Command;
  readonly view: View;
  readonly active: boolean;
  readonly onHover: () => void;
  readonly onChoose: () => void;
}) {
  return (
    // biome-ignore lint/a11y/useFocusableInteractive: the field keeps focus and names this row with aria-activedescendant, as a combobox's listbox does.
    // biome-ignore lint/a11y/useKeyWithClickEvents: the field's own keys (Tab, Enter) choose a row; a click is the pointer's way.
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={cx("command-option flex min-h-(--target) cursor-pointer flex-col justify-center gap-1 rounded-sm px-2 py-1", active && "active bg-block")}
      // A press must not take focus from the field, or a phone's keyboard closes under the finger.
      onPointerDown={(event) => event.preventDefault()}
      onPointerMove={onHover}
      onClick={onChoose}
    >
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className={cx("command-name text-ink", MONO)}>{`/${command.name}`}</span>
        {command.args !== undefined && <span className={cx("command-args text-faint", MONO)}>{command.args}</span>}
        <span className="command-summary text-xs text-mute">{command.summary}</span>
      </span>
      {active && command.note !== undefined && <span className="command-note text-xs text-mute">{command.note(view)}</span>}
    </div>
  );
}

function CommandMenu({ box, listId, options, active, view, onHover, onChoose }: {
  readonly box: RefObject<HTMLDivElement | null>;
  readonly listId: string;
  readonly options: readonly Command[];
  readonly active: number;
  readonly view: View;
  readonly onHover: (index: number) => void;
  readonly onChoose: (command: Command) => void;
}) {
  return (
    <div ref={box} className="command-menu absolute right-0 bottom-[calc(100%+4px)] left-0 z-10 max-h-[min(20rem,50vh)] overflow-y-auto rounded-md border border-solid border-soft bg-paper p-1 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.3)]">
      {options.length === 0 ? (
        <div className="command-empty px-2 py-1 text-xs text-mute">일치하는 명령이 없습니다</div>
      ) : (
        <div id={listId} role="listbox" aria-label="명령">
          {options.map((command, index) => (
            <Option key={command.name} id={`${listId}-${index}`} command={command} view={view} active={index === active} onHover={() => onHover(index)} onChoose={() => onChoose(command)} />
          ))}
        </div>
      )}
      <div className={cx("command-keys px-2 pt-1 text-faint phone:hidden", MONO)}>{"\u2191\u2193 이동 \u00b7 \u21e5 넣기 \u00b7 \u21b5 고르기 \u00b7 esc 닫기"}</div>
    </div>
  );
}

/** Closes the open menu on a press anywhere but the menu or the field, as a picker closes. */
function useOutsidePress(open: boolean, box: RefObject<HTMLDivElement | null>, input: RefObject<HTMLTextAreaElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useLayoutEffect(() => {
    if (!open) return;
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && (box.current?.contains(event.target) || input.current?.contains(event.target))) return;
      latest.current();
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [open, box, input]);
}

/**
 * Whether Escape in this field stops Main's run, as Escape stops the agent in Pi: in Main's own composer, while Main
 * works, and only when no picker, panel or sheet is open for the page-wide Escape to close first. A Ticket's composer
 * never stops anything with it: a Ticket's only stop is the permanent one, behind its own button and question.
 */
function useEscapeStops(view: View): { readonly stops: boolean; readonly stop: () => void } {
  const { state, actions } = useStore(["conversation", viewKey(MAIN)], "picker", "settings", "sheet");
  const working = view.kind === "main" && buildRows(entriesOfView(state, MAIN)).working;
  return { stops: working && state.openPicker === undefined && !state.settingsOpen && !state.sheetOpen, stop: () => void actions.stopMain() };
}

/** Puts `command` in the field as typed text, so the field's own input handler sizes it, keeps the draft and tells the menu. */
function chooseIn(node: HTMLTextAreaElement | null, command: Command, run: boolean): void {
  if (!node) return;
  node.value = choiceText(command);
  node.setSelectionRange(node.value.length, node.value.length);
  node.dispatchEvent(new Event("input", { bubbles: true }));
  if (run) node.form?.requestSubmit();
}

/**
 * The menu of one composer's field: the menu (nothing while closed), the field's combobox attributes, what the field's
 * input tells it, and the field's keys (the menu's first, then Escape stops Main's run, then Enter sends). The draft it reads changes only on input, so
 * a draft restored from an earlier visit opens nothing until a key is typed.
 */
export function useCommandMenu(view: View, key: string, input: RefObject<HTMLTextAreaElement | null>) {
  // The menu is held with the conversation it belongs to: another conversation's draft, or this one's on the way back,
  // starts with it closed (React's way to reset state when a prop changes: set it while rendering).
  const [held, setHeld] = useState<{ readonly key: string; readonly menu: Menu }>({ key, menu: closedMenu });
  if (held.key !== key) setHeld({ key, menu: closedMenu });
  const menu = held.key === key ? held.menu : closedMenu;
  const setMenu = (next: Menu | ((now: Menu) => Menu)) => setHeld((now) => ({ key: now.key, menu: typeof next === "function" ? next(now.menu) : next }));
  const listId = `command-menu-${useId()}`;
  const box = useRef<HTMLDivElement>(null);
  const options = menuOptions(menu);
  const active = options === undefined ? 0 : Math.min(menu.active, options.length - 1);
  const listed = options !== undefined && options.length > 0;

  const escStop = useEscapeStops(view);
  useStoreEvent("sent", (sentKey) => sentKey === key && setMenu(closedMenu));
  useOutsidePress(options !== undefined, box, input, () => setMenu((now) => ({ ...now, dismissed: now.text })));

  const onKey = (event: KeyboardEvent): void => {
    if (ignoredKey(event) || (event.repeat && !matchesShortcut("slash-move", event))) return;
    const modified = event.shiftKey || event.altKey || event.metaKey || event.ctrlKey;
    const step = modified ? undefined : menuKey(menu, event.key);
    if (step !== undefined) {
      event.preventDefault();
      // Escape closes the menu alone, not the panel or picker the page-wide Escape would close next.
      event.stopPropagation();
      setMenu(step.menu);
      if (step.choose) chooseIn(input.current, step.choose.command, step.choose.run);
    } else if (event.key === "Escape" && !modified && escStop.stops) {
      event.preventDefault();
      event.stopPropagation();
      escStop.stop();
    } else if (isSendKey(event)) {
      event.preventDefault();
      input.current?.form?.requestSubmit();
    }
  };

  const field = { role: "combobox", "aria-autocomplete": "list", "aria-expanded": listed, "aria-controls": listed ? listId : undefined, "aria-activedescendant": listed ? `${listId}-${active}` : undefined } as const;
  const rendered = options && <CommandMenu box={box} listId={listId} options={options} active={active} view={view} onHover={(index) => setMenu((now) => ({ ...now, active: index }))} onChoose={(command) => chooseIn(input.current, command, command.args === undefined)} />;
  return { field, menu: rendered, onText: (text: string) => setMenu((now) => typedMenu(now, text)), onKey, escapeStops: escStop.stops };
}
