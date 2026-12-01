// The composer of the conversation `of()` names: the input with its draft, where it sends (the target chip), the model
// and thinking pickers, the last error and the send button. Drafts live in storage per conversation and the caret in
// the store, so a shell swap or a view switch gives back what was being written.

import { currentCatalogueModel, targetOf, ticketOf } from "../state/actions.js";
import { formatPrice, thinkingLabel } from "../state/model.js";
import { resumesOnSend } from "../state/outcome.js";
import { viewKey } from "../state/store.js";
import { modKey } from "./shortcuts.js";
import { el } from "./transcript.js";

const INPUT_MAX_PX = 320;

function button(className, text) {
  const node = el("button", className, text);
  node.type = "button";
  return node;
}

// Gives each composer's input its own id, so its label names it however many composers a shell places.
let mounted = 0;

/** Mounts the composer of `of()` into `box`; returns `{ destroy() }`. */
export function mountComposer(box, { store, actions }, { of }) {
  const { state } = store;
  const form = el("form", "composer");
  const frame = el("div", "composer-frame");
  const input = el("textarea", "composer-input");
  input.rows = 1;
  input.id = `composer-input-${++mounted}`;
  // The label stays in sight and names where the text goes; the placeholder under it is only an example.
  const label = el("label", "composer-label");
  label.htmlFor = input.id;
  const foot = el("div", "composer-foot");
  const agentBar = el("div", "agent-bar");
  const modelControl = el("div", "agent-control");
  const modelToggle = button("model-toggle");
  modelToggle.setAttribute("aria-haspopup", "true");
  const modelPicker = el("div", "agent-popover model-picker");
  modelPicker.id = `model-picker-${mounted}`;
  modelToggle.setAttribute("aria-controls", modelPicker.id);
  modelControl.append(modelToggle, modelPicker);
  const thinkingControl = el("div", "agent-control");
  const thinkingToggle = button("thinking-toggle");
  thinkingToggle.setAttribute("aria-haspopup", "true");
  const thinkingPicker = el("div", "agent-popover thinking-picker");
  thinkingPicker.id = `thinking-picker-${mounted}`;
  thinkingToggle.setAttribute("aria-controls", thinkingPicker.id);
  thinkingControl.append(thinkingToggle, thinkingPicker);
  agentBar.append(modelControl, thinkingControl);
  const targetChip = button("target-chip");
  const error = el("span", "composer-error");
  const hints = button("composer-hints");
  hints.title = "모든 단축키";
  const send = el("button", "composer-send", "\u2191");
  send.type = "submit";
  send.title = "보내기";
  send.setAttribute("aria-label", "보내기");
  foot.append(agentBar, targetChip, error, hints, send);
  frame.append(label, input, foot);
  form.append(frame);
  box.append(form);

  let view = of();

  const autosize = () => {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, INPUT_MAX_PX)}px`;
  };

  // The one control that can put text in the wrong place: the label, the chip and the hint all name where it goes. All
  // is several Tickets at once, so it has no composer.
  function renderMeta() {
    form.hidden = view.kind === "all";
    form.dataset.view = viewKey(view);
    const ticket = view.kind === "ticket";
    const toTicket = ticket && targetOf(state, view) === "ticket";
    targetChip.hidden = !ticket;
    targetChip.textContent = toTicket ? "\u2192 Main" : "\u2192 이 Ticket";
    hints.textContent = `\u21b5 ${toTicket ? "이 Ticket의 Executor에게" : "Main에게"} 보내기 \u00b7 ${modKey()}\u21e7/ 단축키`;
    // An ended Ticket's composer stays live (decision D4): the label says that sending reopens it. The Ticket is the
    // listed one, or one past the list's page read on its own.
    const resumes = toTicket && resumesOnSend(ticketOf(state, view)?.status);
    label.textContent = !ticket ? "Main에게" : resumes ? "이 Ticket의 Executor에게 (보내면 Ticket이 다시 열립니다)" : toTicket ? "이 Ticket의 Executor에게" : "Main에게 (이 Ticket에 대해)";
    input.placeholder = !ticket ? "예: 지금 뭐가 실행 중이야?" : toTicket ? "예: 실패한 테스트를 다시 돌려 줘" : "예: 왜 멈췄어?";
    const sending = state.sending.has(viewKey(view));
    send.disabled = sending;
    send.classList.toggle("sending", sending);
    input.readOnly = sending;
    error.textContent = state.errors.get(viewKey(view)) ?? "";
  }

  // Grouped by provider, each row showing the window and the price per million tokens, the current model marked. The
  // catalogue lists only models Pi holds a credential for; Pi owns logins, this picker only reads its catalogue.
  function renderModelPicker(agent) {
    modelPicker.replaceChildren();
    const { settings, catalogue } = agent ?? {};
    if (!catalogue) return;
    const byProvider = new Map();
    for (const item of catalogue.items) byProvider.set(item.provider, [...(byProvider.get(item.provider) ?? []), item]);
    for (const [provider, items] of byProvider) {
      modelPicker.append(el("div", "agent-group", provider));
      for (const item of items) {
        const current = settings?.model?.provider === item.provider && settings?.model?.model === item.model;
        const row = button(`agent-row${current ? " current" : ""}`);
        const meta = el("span", "agent-row-meta", "");
        meta.append(el("span", undefined, `${item.contextWindow.toLocaleString("ko-KR")} 토큰`), el("span", undefined, formatPrice(item.cost)));
        row.append(el("span", undefined, item.model), meta);
        row.addEventListener("click", () => void actions.applyAgentChange(view, { model: { provider: item.provider, model: item.model } }));
        modelPicker.append(row);
      }
    }
  }

  // The current model's own levels, nothing more: a model with only "off" offers an empty list.
  function renderThinkingPicker(agent) {
    thinkingPicker.replaceChildren();
    for (const level of currentCatalogueModel(agent)?.thinkingLevels ?? []) {
      const row = button(`agent-row${agent.settings?.thinkingLevel === level ? " current" : ""}`, thinkingLabel(level));
      row.addEventListener("click", () => void actions.applyAgentChange(view, { thinkingLevel: level }));
      thinkingPicker.append(row);
    }
  }

  function renderAgent() {
    const agent = state.agents.get(viewKey(view));
    agentBar.hidden = view.kind === "all" || !agent;
    const open = state.openPicker?.key === viewKey(view) ? state.openPicker.which : undefined;
    modelPicker.hidden = open !== "model";
    thinkingPicker.hidden = open !== "thinking";
    modelToggle.setAttribute("aria-expanded", String(open === "model"));
    thinkingToggle.setAttribute("aria-expanded", String(open === "thinking"));
    if (!agent) return;
    const { settings } = agent;
    modelToggle.textContent = settings?.model ? `(${settings.model.provider}) ${settings.model.model}` : "기본 모델";
    thinkingToggle.textContent = thinkingLabel(settings?.thinkingLevel);
    renderModelPicker(agent);
    renderThinkingPicker(agent);
  }

  function loadDraft() {
    input.value = actions.draftOf(view);
    autosize();
  }

  // A click outside the bar closes whichever picker is open; listened only while one is open. The listener follows the
  // store's open picker wherever this composer starts showing it: a picker left open across a shell swap or a view
  // change still closes on an outside click.
  const onOutside = (event) => {
    if (!agentBar.contains(event.target)) actions.setPicker(view, undefined);
  };
  function onPicker() {
    const open = state.openPicker?.key === viewKey(view);
    if (open) document.addEventListener("pointerdown", onOutside);
    else document.removeEventListener("pointerdown", onOutside);
    renderAgent();
  }

  const mine = (key) => key === viewKey(view);
  const offs = [
    store.on("composer", (key) => {
      if (mine(key)) renderMeta();
    }),
    // A sent message leaves the stored draft; reloading it clears this composer even when another one sent it.
    store.on("sent", (key) => {
      if (mine(key)) loadDraft();
    }),
    store.on("agent", (key) => {
      if (mine(key)) renderAgent();
    }),
    store.on("picker", onPicker),
    // The label follows the Ticket's status: an ended Ticket's says that sending reopens it.
    store.on("tickets", renderMeta),
    store.on("ticket", (id) => {
      if (view.kind === "ticket" && id === view.id) renderMeta();
    }),
    store.on("view", () => {
      const next = of();
      if (viewKey(next) === viewKey(view)) return;
      view = next;
      loadDraft();
      renderMeta();
      onPicker();
      void actions.loadAgent(view);
    }),
  ];

  input.addEventListener("input", () => {
    autosize();
    actions.setDraft(view, input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    await actions.send(view, input.value);
    input.focus();
  });
  targetChip.addEventListener("click", () => actions.toggleTarget(view));
  hints.addEventListener("click", () => actions.setSheetOpen(true));
  const openPicker = (which) => actions.setPicker(view, state.openPicker?.key === viewKey(view) && state.openPicker.which === which ? undefined : which);
  modelToggle.addEventListener("click", () => openPicker("model"));
  thinkingToggle.addEventListener("click", () => openPicker("thinking"));

  loadDraft();
  renderMeta();
  onPicker();
  void actions.loadAgent(view);
  const caret = state.caret.get(viewKey(view));
  state.caret.delete(viewKey(view));
  if (caret) {
    input.setSelectionRange(caret.start, caret.end);
    if (caret.focused) input.focus();
  }

  return {
    destroy() {
      actions.rememberCaret(view, { start: input.selectionStart, end: input.selectionEnd, focused: document.activeElement === input });
      document.removeEventListener("pointerdown", onOutside);
      for (const off of offs) off();
      form.remove();
    },
  };
}
