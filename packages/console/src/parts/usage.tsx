// The newest assistant response's tokens, cache rate, cost and context use. All has no one conversation to read.

import { useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { Compact } from "./compact.tsx";
import { useStore } from "../lib/hooks.ts";
import { sortedEntries } from "../state/actions/index.ts";
import { contextTone, contextUsePercent, formatContext, formatCost, formatHitRate, formatUsage, shortModel, thinkingLabel } from "../state/model.ts";
import { viewKey } from "../state/store.ts";
import type { Entry, View } from "../state/types.ts";

function detailsOf(entry: Entry | undefined, contextWindow: number | undefined) {
  const usage = entry?.usage;
  if (!usage) return undefined;
  const hit = formatHitRate(usage);
  const ctx = contextUsePercent(usage, contextWindow);
  const context = ctx !== undefined && contextWindow !== undefined ? { percent: ctx, window: contextWindow } : undefined;
  return {
    usage,
    hit,
    context,
    title: [
      `${shortModel(entry.model)} \u00b7 사고 수준 ${thinkingLabel(entry.thinkingLevel)}`,
      `입력 ${usage.input.toLocaleString("ko-KR")} \u00b7 출력 ${usage.output.toLocaleString("ko-KR")} \u00b7 캐시 읽기 ${usage.cacheRead.toLocaleString("ko-KR")} \u00b7 캐시 쓰기 ${usage.cacheWrite.toLocaleString("ko-KR")}`,
      `캐시 적중률 ${hit} \u00b7 비용 $${usage.cost.toFixed(4)}`,
      ...(context ? [`${context.window.toLocaleString("ko-KR")} 토큰 중 ${context.percent.toFixed(1)}% 사용`] : []),
    ].join("\n"),
  };
}

export function Usage({ view }: { view: View }) {
  const { state } = useStore("conversation", "agent", "view");
  const key = viewKey(view);
  const conversation = view.kind === "all" ? undefined : state.conversations.get(key);
  const entry = conversation && sortedEntries(conversation).findLast((each) => each.kind === "assistant");
  const contextWindow = state.agents.get(key)?.catalogue.items.find((item) => `${item.provider}/${item.model}` === entry?.model)?.contextWindow;
  const details = detailsOf(entry, contextWindow);
  const title = details?.title;
  const lastTitle = useRef<string>(undefined);
  useLayoutEffect(() => {
    // Hiding the line clears its spans, not its last tooltip.
    if (title !== undefined) lastTitle.current = title;
  }, [title]);
  const context = details?.context;
  const tone = contextTone(context?.percent);
  return (
    <div className="usage mx-auto flex max-w-184 flex-wrap gap-3 px-3 pb-[calc(4px+env(safe-area-inset-bottom))] font-mono text-xs leading-auto text-mute" hidden={!details} title={title ?? lastTitle.current}>
      {details && (
        <>
          <span>{formatUsage(details.usage)}</span>
          <span>{`적중률 ${details.hit}`}</span>
          <span>{formatCost(details.usage.cost)}</span>
          {context && <span className={tone && cx(tone, tone === "warn" ? "text-warn" : "text-error")}>{formatContext(context.percent, context.window)}</span>}
          <Compact view={view} />
        </>
      )}
    </div>
  );
}
