// The newest assistant response's tokens, cache rate, cost and context use, for the conversation `of()` names. Hidden
// on the All view: there is no one conversation to read it from.

import { sortedEntries } from "../state/actions.js";
import { cacheHitRate, contextTone, contextUsePercent, formatContext, formatCost, formatUsage, shortModel, thinkingLabel } from "../state/model.js";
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
    const parts = [el("span", undefined, formatUsage(usage)), el("span", undefined, `적중률 ${hit.toFixed(1)}%`), el("span", undefined, formatCost(usage.cost))];
    if (ctx !== undefined) parts.push(el("span", contextTone(ctx), formatContext(ctx, contextWindow)));
    line.append(...parts);
    line.title = [
      `${shortModel(entry.model)} \u00b7 사고 수준 ${thinkingLabel(entry.thinkingLevel)}`,
      `입력 ${usage.input.toLocaleString("ko-KR")} \u00b7 출력 ${usage.output.toLocaleString("ko-KR")} \u00b7 캐시 읽기 ${usage.cacheRead.toLocaleString("ko-KR")} \u00b7 캐시 쓰기 ${usage.cacheWrite.toLocaleString("ko-KR")}`,
      `캐시 적중률 ${hit.toFixed(1)}% \u00b7 비용 $${usage.cost.toFixed(4)}`,
      ...(ctx === undefined ? [] : [`${contextWindow.toLocaleString("ko-KR")} 토큰 중 ${ctx.toFixed(1)}% 사용`]),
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
