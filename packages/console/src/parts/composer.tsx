// Drafts live in storage per conversation and the caret in the store, so a shell swap or a view switch gives back
// what was being written.

import { Fragment, type ReactNode, type RefObject, useCallback, useId, useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import { type Actions, currentCatalogueModel, destinationOf, reportRefOf, ticketOf } from "../state/actions/index.ts";
import { formatPrice, thinkingLabel } from "../state/model.ts";
import { dropLabel, imageLabel, IMAGE_MAX_BYTES, IMAGES_MAX, insertLabels, MESSAGE_MAX_BASE64 } from "../state/attachments.ts";
import { pasteHint, pasteLabel } from "../state/pastes.ts";
import { type State, viewKey } from "../state/store.ts";
import { draftKey } from "../state/actions/saved.ts";
import { encodedSize } from "../state/actions/attachments.ts";
import { readImages } from "../lib/images.ts";
import type { Agent, CatalogueItem, MessageChoice, OpenPicker, View } from "../state/types.ts";
import { useCommandMenu } from "./command-menu.tsx";
import { Icon } from "./icons.tsx";
import { PendingDock } from "./pending-dock.tsx";
import { answeringQuestion, stagedChoice } from "../state/actions/answer.ts";
import { isOtherModeSendKey } from "./shortcuts.ts";
import { sendLabels, shortcutKeys } from "../state/shortcuts.ts";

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

// A stale selection must not move the caret in a newer draft. Only this checksum travels with the selection.
function draftRevision(text: string): number {
  let revision = 0;
  for (let i = 0; i < text.length; i++) revision = (Math.imul(31, revision) + text.charCodeAt(i)) | 0;
  return revision;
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
    actions.restorePastes(activeView, sessionStorage);
    void actions.loadAgent(activeView);
  }, [key, actions]);

  // Reload the draft even if another composer sent the message.
  useStoreEvent("sent", (sentKey) => {
    if (sentKey !== key || !input.current) return;
    input.current.value = actions.draftOf(view);
    autosize(input.current);
  });

  // A waiting message came back to this composer (the dock's pencil): it is the draft now, and the field takes the focus.
  useStoreEvent("compose", (composeKey) => {
    if (composeKey !== key || !input.current) return;
    input.current.value = actions.draftOf(view);
    autosize(input.current);
    input.current.focus();
  });

  const remember = useCallback((node: HTMLTextAreaElement) => {
    actions.rememberCaret(latest.current, {
      start: node.selectionStart, end: node.selectionEnd, focused: document.activeElement === node,
      revision: draftRevision(node.value),
    });
  }, [actions]);
  useStoreEvent("snapshot", () => {
    if (input.current) remember(input.current);
  });

  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    const mountedKey = viewKey(latest.current);
    const caret = state.caret.get(mountedKey);
    state.caret.delete(mountedKey);
    if (caret && caret.revision === draftRevision(node.value)) {
      node.setSelectionRange(caret.start, caret.end);
      if (caret.focused) node.focus();
    }
    return () => remember(node);
  }, [state, remember]);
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

// v29p's one composer (.cmp): who it goes to and what rides along sit inside the box as chips, the arrow sends, and the
// line under the field says how. Main's own composer has no chips: its place says where it sends.
function Destination({ view, inputId, input, actions, state, submit }: {
  view: View;
  inputId: string;
  input: RefObject<HTMLTextAreaElement | null>;
  actions: Actions;
  state: State;
  /** Sends what the field holds, with this message's own mode when the person asked for one. */
  submit: (mode?: MessageChoice) => Promise<void>;
}) {
  const key = viewKey(view);
  // The chip, label, hint and placeholder all name one destination. All is several Tickets, so it has no composer.
  const to = destinationOf(state, view);
  const sending = state.sending.has(key);
  const labels = state.inputMode && sendLabels(state.inputMode);
  const slash = useCommandMenu(view, key, input);
  const chips = view.kind === "report";
  const ticket = ticketOf(state, view);
  const question = answeringQuestion(state, view);
  // A choice staged on an Interview a newer Report replaced is no choice here: the arrow waits until one is picked again.
  const choice = ticket && question !== undefined ? stagedChoice(state, ticket.ticketId, question, question.reportSeq) : undefined;
  const hasQuestions = (ticket?.questions?.length ?? 0) > 0;
  const recipient = question ? "ticket" : to.to;
  const recipientMode = recipient === "ticket" && !question && hasQuestions ? "ticket-message" : recipient;
  const attached = state.attachments.get(key) ?? [];
  const pastes = state.pastes.get(key) ?? [];
  // A paste too long for the field waits beside it; a short one is the browser's own paste, as it always was. An answer to
  // a question goes to the Executor without the composer's own message, so a paste held here would never be sent.
  const keepPaste = (field: HTMLTextAreaElement, text: string) => {
    if (question !== undefined) {
      actions.setComposerError(view, "질문에 답할 때는 입력란에 그대로 붙여넣습니다");
      return false;
    }
    if (!actions.addPaste(view, text)) return false;
    // What the paste covered is gone with it, as it would be if it had been typed over.
    if (field.selectionStart !== field.selectionEnd) field.setRangeText("", field.selectionStart, field.selectionEnd, "preserve");
    actions.setDraft(view, field.value);
    return true;
  };
  /** Puts a held paste back into the field where the person is writing, for the times they would rather edit it there. */
  const takePaste = (field: HTMLTextAreaElement, id: string) => {
    const text = actions.takePaste(view, id);
    if (text === undefined) return;
    const at = { start: field.selectionStart, end: field.selectionEnd };
    const value = `${field.value.slice(0, at.start)}${text}${field.value.slice(at.end)}`;
    field.value = value;
    actions.setDraft(view, value);
    autosize(field);
    slash.onText(value);
    // The chip that held the control is gone, so the field takes the focus and the caret lands after what was put in.
    field.focus();
    field.setSelectionRange(at.start + text.length, at.start + text.length);
  };
  // A pasted picture becomes a label where the person was writing, and the picture itself waits beside the field until the
  // message goes. A message to a Ticket's Executor cannot carry one yet, so it says so instead of dropping it.
  const attach = async (field: HTMLTextAreaElement, files: readonly File[]) => {
    // Which recipient will take this message, not which one the field was drawn with: an answer goes to the Executor
    // whatever the chip says, and a picture it cannot carry must not be pasted into one.
    if (recipient !== "main") {
      actions.setComposerError(view, "이미지는 Main에게 보내는 메시지에만 붙일 수 있습니다");
      return;
    }
    state.readingImages++;
    const read = await readImages(files, encodedSize(attached)).finally(() => { state.readingImages--; });
    const at = { start: field.selectionStart, end: field.selectionEnd };
    const labels = actions.addAttachments(view, read.images);
    const incomplete = read.refused > 0 || labels.length < read.images.length;
    actions.setComposerError(view, incomplete
      ? `이미지는 한 메시지에 ${IMAGES_MAX}개까지, 한 장 ${IMAGE_MAX_BYTES / 1024 ** 2}MiB, 인코딩 후 합계 ${MESSAGE_MAX_BASE64 / 1024 ** 2}MiB까지입니다. ${files.length - labels.length}장을 붙이지 못했습니다`
      : undefined);
    if (labels.length === 0) return;
    const tail = field.value.length - at.end;
    const value = insertLabels(field.value, at, labels.map(imageLabel));
    field.value = value;
    actions.setDraft(view, value);
    autosize(field);
    field.setSelectionRange(value.length - tail, value.length - tail);
    slash.onText(value);
  };
  // The recipient pill shares the model toolbar on both shells, leaving the writing row clear. A transparent native select
  // retains the platform's picker and keyboard behavior while the visible face matches the other compact controls.
  return (
    <div className="composer-frame cmp relative mx-auto my-0 flex w-full max-w-184 flex-col gap-1 rounded-lg bg-page p-2 [box-shadow:inset_0_0_0_1px_var(--soft)] phone:gap-0 phone:p-1">
      {slash.menu}
      <label className="composer-label sr-only" htmlFor={inputId}>{question ? "이 Ticket의 Executor에게" : to.label}</label>
      {chips && !question ? (
        <div className="composer-head flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={cx("target-chip composer-to rounded-full bg-[color-mix(in_oklch,var(--brand)_14%,transparent)] px-2 text-xs leading-5 font-medium text-brand disabled:cursor-default", "[&:hover:enabled]:bg-[color-mix(in_oklch,var(--brand)_22%,transparent)]")}
            disabled={!to.switchable}
            title={to.switchable ? `누르면 ${to.to === "ticket" ? "Main" : "이 Ticket의 Executor"}에게 보냅니다` : ""}
            onClick={() => actions.toggleTarget(view)}
          >
            {to.chip}
          </button>
          {view.kind === "report" ? <span className="composer-ref rounded-full bg-block px-2 font-mono text-xs leading-5 text-mute" id={`${inputId}-ref`}>{`${ticketOf(state, view)?.displayId ?? "Ticket"} · Report #${view.seq}`}</span> : null}
        </div>
      ) : null}
      <p className="composer-note m-0 text-xs text-warn" hidden={to.note === undefined}>{to.note}</p>
      <div className="cmp-row flex items-end gap-1">
        <textarea
          ref={input}
          className="composer-input block max-h-80 min-h-7 min-w-0 flex-1 resize-none overflow-y-auto border-none bg-transparent px-0.5 py-1 text-sm leading-5 text-ink placeholder:text-faint focus:outline-none phone:max-h-40"
          id={inputId}
          rows={1}
          aria-describedby={view.kind === "report" && !question ? `${inputId}-ref` : undefined}
          placeholder={view.kind === "report" && question ? "메시지를 입력하세요" : to.placeholder}
          readOnly={sending}
          {...slash.field}
          onInput={({ currentTarget }) => {
            autosize(currentTarget);
            actions.setDraft(view, currentTarget.value);
            slash.onText(currentTarget.value);
          }}
          onKeyDown={({ nativeEvent }) => {
            if (isOtherModeSendKey(nativeEvent) && !state.sending.has(key)) {
              nativeEvent.preventDefault();
              void submit("other");
              return;
            }
            slash.onKey(nativeEvent);
          }}
          onPaste={(event) => {
            const files = Array.from(event.clipboardData.files).filter((file) => file.type.startsWith("image/"));
            if (files.length > 0) {
              event.preventDefault();
              void attach(event.currentTarget, files);
              return;
            }
            // Text short enough to read in the field is the browser's own paste; a log or a file is held beside it.
            const text = event.clipboardData.getData("text/plain");
            if (keepPaste(event.currentTarget, text)) event.preventDefault();
          }}
        />
        {/* The press holds the arrow still: the field goes read-only, `disabled` dims the button, and the
            conversation's own line says what runs. A turning button would be a second working indicator. */}
        <button
          type="submit"
          className="composer-send grid size-7 flex-none place-items-center rounded-sm bg-brand text-on-brand disabled:opacity-60 phone:size-(--target)"
          title="보내기"
          aria-label="보내기"
          aria-busy={sending}
          disabled={sending || (view.kind === "report" && reportRefOf(state, view) === undefined) || (question !== undefined && choice === undefined && actions.draftOf(view).trim() === "")}
        >
          <Icon name="arrow-up" size={16} />
        </button>
      </div>
      {pastes.length === 0 ? null : (
        <div className="composer-pastes flex flex-wrap items-center gap-1">
          {pastes.map((paste) => (
            <span
              className="composer-paste flex min-w-0 items-center gap-1 rounded-md border border-soft px-2"
              key={paste.id}
              // The chip's own words say how much, not what: its title names the paste and says where it goes.
              title={`${pasteHint(paste)}\n보내면 메시지 끝에 함께 갑니다`}
            >
              <span className={cx("truncate text-mute", mono)}>{pasteLabel(paste)}</span>
              <button
                type="button"
                className="paste-take flex-none rounded-sm px-1 text-mute underline decoration-dotted underline-offset-2 disabled:opacity-60 [&:hover]:text-ink phone:min-h-(--target)"
                aria-label={`${pasteLabel(paste)} 입력란으로 옮기기`}
                title="이 붙여넣기를 입력란으로 옮깁니다"
                disabled={sending}
                onClick={(event) => {
                  const field = event.currentTarget.closest<HTMLElement>(".composer")?.querySelector<HTMLTextAreaElement>(".composer-input");
                  if (field !== null && field !== undefined) takePaste(field, paste.id);
                }}
              >
                텍스트로 붙여넣기
              </button>
              <button
                type="button"
                className="paste-remove flex-none rounded-sm px-1 text-mute disabled:opacity-60 [&:hover]:text-ink phone:min-h-(--target)"
                aria-label={`${pasteLabel(paste)} 빼기`}
                title="빼기"
                disabled={sending}
                onClick={(event) => {
                  actions.removePaste(view, paste.id);
                  // The control goes with the chip: the field takes the focus rather than the page's body.
                  event.currentTarget.closest<HTMLElement>(".composer")?.querySelector<HTMLTextAreaElement>(".composer-input")?.focus();
                }}
              >
                <Icon name="close" size={14} />
              </button>
            </span>
          ))}
        </div>
      )}
      {attached.length === 0 ? null : (
        <div className="composer-attachments flex flex-wrap items-start gap-1">
          {attached.map((image) => (
            <div className="composer-attachment relative size-12 shrink-0 overflow-hidden rounded-md border border-soft phone:size-16" key={image.id}>
              <img className="size-full object-cover" src={`data:${image.mimeType};base64,${image.data}`} alt={imageLabel(image.label)} title={image.name} />
              <span aria-hidden="true" className={cx("absolute bottom-0 left-0 bg-page px-1 text-ink", mono)}>{`#${image.label}`}</span>
              {/* The control is a phone target in the corner; what it draws is a small mark, so the picture it takes
                  away stays visible under it. */}
              <button
                type="button"
                className="attachment-remove absolute top-0 right-0 grid size-6 place-items-center phone:size-(--target)"
                aria-label={`${imageLabel(image.label)} 빼기`}
                title="이미지 빼기"
                onClick={(event) => {
                  // The picture's own label leaves the message with it, and the labels above it come down one, so the
                  // words name the pictures that are sent, in the order they are sent.
                  const field = event.currentTarget.closest<HTMLElement>(".composer")?.querySelector<HTMLTextAreaElement>(".composer-input");
                  if (field !== null && field !== undefined) {
                    const next = dropLabel(field.value, image.label);
                    if (next !== field.value) {
                      field.value = next;
                      actions.setDraft(view, next);
                      autosize(field);
                      slash.onText(next);
                    }
                  }
                  actions.removeAttachment(view, image.id);
                }}
              >
                <span className="grid size-5 place-items-center rounded-sm bg-page text-ink">
                  <Icon name="close" size={14} />
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
      <div className={cx("composer-foot flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 phone:flex-nowrap phone:gap-1", view.kind === "ticket" && "phone:[&>.agent-bar]:flex-1 phone:[&>.agent-bar]:justify-end phone:[&_.model-toggle]:font-sans phone:[&_.thinking-toggle]:font-sans")}>
        {view.kind === "ticket" || (view.kind === "report" && hasQuestions) ? (
          <label className="composer-recipient relative flex h-(--target) flex-none items-center gap-1 rounded-md bg-[color-mix(in_oklch,var(--brand)_8%,transparent)] px-3 text-xs text-brand [box-shadow:inset_0_0_0_1px_color-mix(in_oklch,var(--brand)_15%,transparent)] focus-within:outline-2 focus-within:outline-offset-[-2px] focus-within:outline-focus">
            <span aria-hidden="true">{recipient === "ticket" ? "Executor" : "Main"}</span>
            <span aria-hidden="true">⌄</span>
            <select
              className="recipient-select absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-default"
              aria-label="받는 대상"
              value={recipientMode}
              disabled={view.kind === "ticket" && !to.switchable}
              onChange={({ currentTarget }) => {
                const mode = currentTarget.value;
                if (ticket && hasQuestions) actions.selectAnswer(ticket.ticketId, mode === "ticket" ? undefined : null);
                const target = mode === "main" ? "main" : "ticket";
                if (view.kind === "ticket" && target !== to.to) actions.toggleTarget(view);
              }}
            >
              <option value="ticket">Executor</option>
              {view.kind === "ticket" && hasQuestions ? <option value="ticket-message">Executor · 일반 메시지</option> : null}
              <option value="main">Main</option>
            </select>
          </label>
        ) : null}
        <AgentBar view={view} agent={state.agents.get(key)} open={state.openPicker?.key === key ? state.openPicker.which : undefined} actions={actions} />
        <button type="button" className={cx("composer-hints min-w-0 text-left text-faint phone:ml-auto phone:shrink-0 phone:px-1 phone:font-sans [&:hover]:text-ink", mono)} title="모든 단축키" onClick={() => actions.setSheetOpen(true)}>
          {slash.escapeStops && <span className="phone:sr-only">Esc 중지 · </span>}
          <span className="whitespace-nowrap phone:block">Enter {labels?.send}<span className="phone:sr-only">{labels ? "로 보내기" : "보내기"}</span></span>
          {labels && (
            <>
              <span className="phone:sr-only"> · </span>
              <span className="whitespace-nowrap phone:block">{shortcutKeys("send-other").join("")} {labels["send-other"]}<span className="phone:sr-only">로 보내기</span></span>
            </>
          )}
          <span className="phone:sr-only"> · Shift+Enter 줄바꿈</span>
          {view.kind === "report" && !question && <span className="phone:sr-only"> · 보내면 이 보고도 처리됩니다</span>}
        </button>
      </div>
      <span className={cx("composer-error wrap-anywhere text-error empty:hidden", mono)}>
        {state.unsavedDrafts.has(draftKey(view)) ? "초안을 저장하지 못했습니다. 새로고침 전에 복사해 주세요. " : null}
        {state.unsavedPastes.has(key) ? "붙여넣은 텍스트를 저장하지 못했습니다. 새로고침 전에 복사해 주세요. " : null}
        {state.errors.get(key)}
      </span>
    </div>
  );
}

/**
 * Main's composer, or a Ticket's and a Report's. The frame is as wide as the transcript column above it (`max-w-184`,
 * the reading column's 736 px), so the field and the messages it answers line up edge to edge in every tab.
 */
export function Composer({ view }: { readonly view: View }) {
  const key = viewKey(view);
  // The label follows the Ticket's status: an ended Ticket's says that sending reopens it.
  const { state, actions } = useStore("input-mode", ["composer", key], ["agent", key], "picker", "tickets", "view", ...(view.kind === "report" ? [["conversation", viewKey({ kind: "main" })] as const] : []), ...(view.kind === "ticket" ? [["ticket", view.id] as const] : []));
  const input = useDraft(view, key, actions, state);
  // Each input has its own id so its label names it however many composers the shell places.
  const inputId = `composer-input-${useId()}`;
  // Sends what the field holds: the conversation's default mode, or the other one for this message alone when the person
  // held Option (Alt) as they pressed Enter.
  const submit = async (mode?: MessageChoice) => {
    const node = input.current;
    if (!node) return;
    if (answeringQuestion(state, view)) await actions.sendAnswer(view, node.value, mode);
    else await actions.send(view, node.value, mode === undefined ? undefined : { mode });
    node.focus();
  };
  return (
    <form
      className="composer flex flex-col px-3 pt-2 pb-[calc(12px+env(safe-area-inset-bottom))] phone:pt-1 phone:pb-[calc(4px+env(safe-area-inset-bottom))]"
      data-view={key}
      hidden={view.kind === "all"}
      onSubmit={async (event) => {
        event.preventDefault();
        await submit();
      }}
    >
      <PendingDock view={view} />
      <Destination view={view} inputId={inputId} input={input} actions={actions} state={state} submit={submit} />
    </form>
  );
}
