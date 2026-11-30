// The newest assistant response's tokens, cache rate, cost and context use, for the conversation `of()` names. Hidden
// on the All view: there is no one conversation to read it from.

import { sortedEntries } from "../state/actions.js";
import { cacheHitRate, contextTone, contextUsePercent, formatContext, formatCost, formatUsage, shortModel } from "../state/model.js";
import { viewKey } from "../state/store.js";
import { el } from "./transcript.js";

export function mountUsage(box, { store }, { of }) {
  const { state } = store;
  const line = el("div", "usage");
  box.append(line);

  function render() {
    const view = of();
    const conversation = view.kind === "all" ? undefined : state.conversations.get(viewKey(view));
    const entry = conversation === undefined ? undefined : sortedEntries(conversation).reverse().find((each) => each.kind === "assistant");
    line.hidden = !entry?.usage;
    line.replaceChildren();
    if (!entry?.usage) return;
    const { usage } = entry;
    const hit = cacheHitRate(usage);
    const contextWindow = state.agents.get(viewKey(view))?.catalogue.items.find((item) => `${item.provider}/${item.model}` === entry.model)?.contextWindow;
    const ctx = contextUsePercent(usage, contextWindow);
    const parts = [el("span", undefined, formatUsage(usage)), el("span", undefined, `${hit.toFixed(1)}% hit`), el("span", undefined, formatCost(usage.cost))];
    if (ctx !== undefined) parts.push(el("span", contextTone(ctx), formatContext(ctx, contextWindow)));
    line.append(...parts);
    line.title = [
      `${shortModel(entry.model)} \u00b7 thinking ${entry.thinkingLevel ?? "off"}`,
      `input ${usage.input} \u00b7 output ${usage.output} \u00b7 cache read ${usage.cacheRead} \u00b7 cache write ${usage.cacheWrite}`,
      `${hit.toFixed(1)}% cache hit \u00b7 cost $${usage.cost.toFixed(4)}`,
      ...(ctx === undefined ? [] : [`${ctx.toFixed(1)}% of ${contextWindow.toLocaleString()} tokens`]),
    ].join("\n");
  }

  const offs = ["conversation", "agent", "view"].map((topic) => store.on(topic, render));
  render();
  return {
    destroy() {
      for (const off of offs) off();
      line.remove();
    },
  };
}
