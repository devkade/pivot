// Drafts live in storage per conversation and the caret in the store, so a shell swap or a view switch gives back
// what was being written.

import { Fragment, type ReactNode, type RefObject, useId, useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { type Actions, currentCatalogueModel, destinationOf } from "../state/actions/index.ts";
import { formatPrice, thinkingLabel } from "../state/model.ts";
import { type State, viewKey } from "../state/store.ts";
import type { Agent, CatalogueItem, OpenPicker, View } from "../state/types.ts";
import { useCommandMenu } from "./command-menu.tsx";
import { modKey } from "./shortcuts.ts";

const INPUT_MAX_PX = 320;
const mono = "font-mono text-xs leading-auto";
const rowClass = "agent-row flex items-center justify-between gap-2 rounded-sm text-left text-xs text-ink [&:hover]:bg-block";
const currentRow = "current font-semibold [box-shadow:inset_2px_0_0_var(--ink)]";

function autosize(input: HTMLTextAreaElement) {
  input.style.height = "auto";
  // An empty field is one row tall (or the control's minimum) however long its placeholder is: scrollHeight would count
  // a placeholder that wraps on a phone, growing the field only to shrink it when the first key is typed.
  const content = input.value === "" ? input.clientHeight : input.scrollHeight;
  input.style.height = `${Math.min(content, INPUT_MAX_PX)}px`;
}

function useDraft(view: View, key: string, actions: Actions, state: State) {
  const input = useRef<HTMLTextAreaElement>(null);
  const latest = useRef(view);
  useLayoutEffect(() => {
    latest.current = view;
  }, [view]);

  // The viewed key (rather than the View object's identity) decides when a different draft is loaded.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Reload the draft whenever its key changes.
  useLayoutEffect(() => {
    if (!input.current) return;
    const activeView = latest.current;
    input.current.value = actions.draftOf(activeView);
    autosize(input.current);
    void actions.loadAgent(activeView);
  }, [key, actions]);

  // Reload the draft even if another composer sent the message.
  useStoreEvent("sent", (sentKey) => {
    if (sentKey !== key || !input.current) return;
    input.current.value = actions.draftOf(view);
    autosize(input.current);
  });

  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    const mountedKey = viewKey(latest.current);
    const caret = state.caret.get(mountedKey);
    state.caret.delete(mountedKey);
    if (caret) {
      node.setSelectionRange(caret.start, caret.end);
      if (caret.focused) node.focus();
    }
    return () => {
      actions.rememberCaret(latest.current, { start: node.selectionStart, end: node.selectionEnd, focused: document.activeElement === node });
    };
  }, [actions, state]);
  return input;
}

// Grouped by provider, each row showing the window and the price per million tokens, the current model marked. The
// catalogue lists only models Pi holds a credential for; Pi owns logins, this picker only reads its catalogue.
function ModelRows({ agent, view, actions }: { agent: Agent | undefined; view: View; actions: Actions }) {
  if (!agent?.catalogue) return null;
  const current = agent.settings?.model;
  const byProvider = new Map<string, CatalogueItem[]>();
  for (const item of agent.catalogue.items) {
    const items = byProvider.get(item.provider);
    if (items) items.push(item);
    else byProvider.set(item.provider, [item]);
  }
  return Array.from(byProvider, ([provider, items]) => (
    <Fragment key={provider}>
      <div className={cx("agent-group mt-2 mb-1 text-mute first:mt-0", mono)}>{provider}</div>
      {items.map((item) => (
        <button
          type="button"
          key={item.model}
          className={cx(rowClass, "w-full px-2 py-1", current?.provider === provider && current.model === item.model && currentRow)}
          onClick={() => void actions.applyAgentChange(view, { model: { provider, model: item.model } })}
        >
          <span>{item.model}</span>
          <span className={cx("agent-row-meta flex gap-2 text-mute", mono)}>
            <span>{item.contextWindow.toLocaleString("ko-KR")} 토큰</span>
            <span>{formatPrice(item.cost)}</span>
          </span>
        </button>
      ))}
    </Fragment>
  ));
}

type Picker = OpenPicker["which"];

function AgentControl({ which, id, label, open, toggle, children }: {
  which: Picker;
  id: string;
  label: string | undefined;
  open: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  return (
    // The control must be at least as wide as a target, so the two toggles cannot overlap; the toggle is as wide as that
    // control, so a narrow composer truncates its label instead of drawing it over its neighbour.
    <div className="agent-control relative min-w-(--target)">
      <button
        type="button"
        className={cx(
          which === "model" ? "model-toggle" : "thinking-toggle",
          "w-full max-w-72 truncate rounded-sm px-2 text-mute transition-[background-color,color] duration-120 ease-[ease] [&:hover]:bg-block [&:hover]:text-ink",
          mono,
        )}
        aria-haspopup="true"
        aria-controls={id}
        aria-expanded={open}
        onClick={toggle}
      >
        {label}
      </button>
      <div
        id={id}
        className={cx(
          "agent-popover absolute bottom-[calc(100%+4px)] left-0 z-10 max-h-80 overflow-y-auto rounded-md border border-soft bg-paper p-2 shadow-[0_8px_24px_-8px_rgb(0_0_0/0.3)]",
          which === "model" ? "model-picker min-w-55" : "thinking-picker flex min-w-0 flex-wrap gap-1",
        )}
        hidden={!open}
      >
        {children}
      </div>
    </div>
  );
}

function AgentBar({ view, agent, open, actions }: { view: View; agent: Agent | undefined; open: Picker | undefined; actions: Actions }) {
  const id = useId();
  const bar = useRef<HTMLDivElement>(null);
  // When agent data disappears the old bar is hidden, keeping its last labels and rows.
  const lastAgent = useRef(agent);
  useLayoutEffect(() => {
    if (agent) lastAgent.current = agent;
  }, [agent]);
  const rendered = agent ?? lastAgent.current;
  const model = rendered?.settings?.model;

  // A picker left open across a shell swap or a view change still closes on an outside click.
  useLayoutEffect(() => {
    if (!open) return;
    const node = bar.current;
    const onOutside = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !node?.contains(event.target)) actions.setPicker(view, undefined);
    };
    document.addEventListener("pointerdown", onOutside);
    return () => document.removeEventListener("pointerdown", onOutside);
  }, [open, view, actions]);

  return (
    <div ref={bar} className="agent-bar flex min-w-0 flex-[0_1_auto] gap-1" hidden={view.kind === "all" || !agent}>
      <AgentControl
        which="model"
        id={`model-picker-${id}`}
        label={model ? `(${model.provider}) ${model.model}` : rendered && "기본 모델"}
        open={open === "model"}
        toggle={() => actions.setPicker(view, open === "model" ? undefined : "model")}
      >
        <ModelRows agent={rendered} view={view} actions={actions} />
      </AgentControl>
      <AgentControl
        which="thinking"
        id={`thinking-picker-${id}`}
        label={rendered && thinkingLabel(rendered.settings?.thinkingLevel)}
        open={open === "thinking"}
        toggle={() => actions.setPicker(view, open === "thinking" ? undefined : "thinking")}
      >
        {/* The current model's own levels, nothing more: a model with only "off" offers an empty list. */}
        {(currentCatalogueModel(rendered)?.thinkingLevels ?? []).map((level) => (
          <button
            type="button"
            key={level}
            className={cx(rowClass, "w-auto border border-soft px-2", rendered?.settings?.thinkingLevel === level && currentRow)}
            onClick={() => void actions.applyAgentChange(view, { thinkingLevel: level })}
          >
            {thinkingLabel(level)}
          </button>
        ))}
      </AgentControl>
    </div>
  );
}

function Destination({ view, inputId, input, actions, state }: {
  view: View;
  inputId: string;
  input: RefObject<HTMLTextAreaElement | null>;
  actions: Actions;
  state: State;
}) {
  const key = viewKey(view);
  // The chip, label, hint and placeholder all name one destination. All is several Tickets, so it has no composer.
  const to = destinationOf(state, view);
  const sending = state.sending.has(key);
  const slash = useCommandMenu(view, key, input);
  return (
    <div className="composer-frame relative mx-auto my-0 w-full max-w-184 rounded-lg bg-paper [box-shadow:inset_0_0_0_1px_var(--soft)]">
      {slash.menu}
      {/* v29p: who the message goes to, and what rides along with it, sit inside the box as chips. */}
      <div className="composer-head flex flex-wrap items-center gap-2 px-3 pt-2">
        <label className="composer-label rounded-sm bg-block px-2 font-mono text-xs leading-5 text-ink" htmlFor={inputId}>{to.label}</label>
        {view.kind === "report" ? (
          <>
            <span className="composer-ref rounded-sm border border-soft px-2 font-mono text-xs leading-5 text-mute" id={`${inputId}-ref`}>{`${view.ticketId} · Report #${view.seq}`}</span>
            <span className="composer-ref-note text-xs text-mute">보내면 이 보고는 처리됩니다</span>
          </>
        ) : null}
      </div>
      <p className="composer-note m-0 px-3 pt-0.5 text-xs text-warn" hidden={to.note === undefined}>{to.note}</p>
      <textarea
        ref={input}
        className="composer-input block max-h-80 w-full resize-none overflow-y-auto border-none bg-transparent px-3 py-1 text-base leading-[1.5] text-ink focus:outline-none phone:text-[16px]"
        id={inputId}
        rows={1}
        aria-describedby={view.kind === "report" ? `${inputId}-ref` : undefined}
        placeholder={to.placeholder}
        readOnly={sending}
        {...slash.field}
        onInput={({ currentTarget }) => {
          autosize(currentTarget);
          actions.setDraft(view, currentTarget.value);
          slash.onText(currentTarget.value);
        }}
        onKeyDown={({ nativeEvent }) => slash.onKey(nativeEvent)}
      />
      <div className="composer-foot flex items-center gap-2 pb-2 pr-1 pl-2">
        <AgentBar view={view} agent={state.agents.get(key)} open={state.openPicker?.key === key ? state.openPicker.which : undefined} actions={actions} />
        <button
          type="button"
          className={cx("target-chip flex-none whitespace-nowrap rounded-sm border border-soft px-2 text-mute [&:hover:enabled]:text-ink disabled:border-dashed", mono)}
          hidden={view.kind !== "ticket"}
          disabled={!to.switchable}
          title={to.switchable ? `누르면 ${to.to === "ticket" ? "Main" : "이 Ticket의 Executor"}에게 보냅니다` : ""}
          onClick={() => actions.toggleTarget(view)}
        >
          {to.chip}
        </button>
        <span className={cx("composer-error min-w-0 flex-1 truncate text-error", mono)}>{state.errors.get(key)}</span>
        <button
          type="button"
          className={cx("composer-hints min-w-0 flex-[0_1_auto] truncate text-faint [&:hover]:text-ink phone:hidden desktop:[.frame[data-narrow=true]>.mainbar_&]:hidden", mono)}
          title="모든 단축키"
          onClick={() => actions.setSheetOpen(true)}
        >
          {`${slash.escapeStops ? "esc 중지 \u00b7 " : ""}\u21b5 ${to.hint} 보내기 \u00b7 ${modKey()}\u21e7/ 단축키`}
        </button>
        <button
          type="submit"
          className={cx("composer-send ml-auto size-7 flex-none rounded-sm bg-brand text-base text-on-brand disabled:opacity-60 phone:size-(--target)", sending && "sending animate-spin-fast")}
          title="보내기"
          aria-label="보내기"
          disabled={sending}
        >
          {"\u2191"}
        </button>
      </div>
    </div>
  );
}

export function Composer({ view }: { view: View }) {
  const key = viewKey(view);
  // The label follows the Ticket's status: an ended Ticket's says that sending reopens it.
  const { state, actions } = useStore(["composer", key], ["agent", key], "picker", "tickets", "view", ...(view.kind === "ticket" ? [["ticket", view.id] as const] : []));
  const input = useDraft(view, key, actions, state);
  // Each input has its own id so its label names it however many composers the shell places.
  const inputId = `composer-input-${useId()}`;
  return (
    <form
      className="composer flex flex-col bg-paper px-3 pt-2 pb-[calc(12px+env(safe-area-inset-bottom))] phone:border-t phone:border-hair"
      data-view={key}
      hidden={view.kind === "all"}
      onSubmit={async (event) => {
        event.preventDefault();
        const node = input.current;
        if (!node) return;
        await actions.send(view, node.value);
        node.focus();
      }}
    >
      <Destination view={view} inputId={inputId} input={input} actions={actions} state={state} />
    </form>
  );
}
