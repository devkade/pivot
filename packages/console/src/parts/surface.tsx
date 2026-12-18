// The prose views every surface draws with — the emphasis markers a live catalog renders, and the plain text a surface
// without one keeps — and the small readers a component uses on its resolved props. The A2UI frame itself is
// parts/a2ui.tsx, on the official React renderer.
import { createContext, Fragment, useContext, useMemo, type ReactNode } from "react";
import { plainEmphasis, viewRenderer } from "@pivot/extension-api/render";
import { EMPHASIS_LEVEL_LABELS, statusEmphasis, type EmphasisFact, type EmphasisLevel } from "@pivot/extension-api/emphasis";

const tones = {
  ok: "bg-ok/10 text-ok", fail: "bg-error/10 text-error", attention: "bg-warn/15 text-warn",
  consequence: "bg-error text-paper", work: "bg-brand/10 text-brand", ownership: "bg-brand text-on-brand", context: "bg-soft text-ink",
};
/** The tone a marker of each level draws in, so a surface's own state word takes the same one. */
export const EMPHASIS_TONES: Readonly<Record<EmphasisLevel, string>> = tones;

/** Render validated semantic views as React elements in declared order. */
export function reactViews(catalogs: unknown) {
  return viewRenderer<ReactNode>(catalogs, ({ role, level }, content, id) => {
    const body = role === "list" && Array.isArray(content)
      ? <ul>{content.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: ordered children in a fixed snapshot.
        <li key={index}>{item}</li>
      ))}</ul> : content;
    if (!level) return <Fragment key={id}>{body}</Fragment>;
    return <strong key={id} data-level={level} className={`rounded-sm px-1.5 py-0.5 text-[0.9em] ${tones[level]}`}>
      <span className="sr-only">{EMPHASIS_LEVEL_LABELS[level]} </span>{body}
    </strong>;
  });
}

/** Suspend prose markers inside links. */
export const ProseViews = createContext<ReturnType<typeof reactViews> | undefined>(undefined);

/** True when an active catalog draws markers at `level`; a surface's own state word then takes the same emphasis. */
export function useEmphasisLevel(level: EmphasisLevel | undefined): boolean {
  const views = useContext(ProseViews);
  return level !== undefined && views?.hasLevel(level) === true;
}

/** The level and tone a status word takes when an active catalog draws that level; absent when it draws plain. */
export function useStatusEmphasis(state: string): { readonly level: EmphasisLevel | undefined; readonly tone: string | undefined } {
  const fact: EmphasisFact | undefined = statusEmphasis(state);
  const emphasized = useEmphasisLevel(fact?.level);
  return emphasized && fact !== undefined ? { level: fact.level, tone: EMPHASIS_TONES[fact.level] } : { level: undefined, tone: undefined };
}

/** Keep a catalog snapshot for the conversation. */
export function LiveViews({ catalogs, children }: { catalogs: unknown; children?: ReactNode }) {
  const views = useMemo(() => reactViews(catalogs), [catalogs]);
  return <ProseViews.Provider value={views}>{children}</ProseViews.Provider>;
}

/** Read only a plain Markdown text token. Pivot's own fallback markers read as their plain label without a catalog. */
export function ProseText({ text }: { text: string }) {
  const views = useContext(ProseViews);
  return views === undefined ? plainEmphasis(text) : views.prose(text);
}

/** True for a JSON object, the shape a resolved prop takes when it carries a value. */
export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** A prop as the text a component draws; anything else draws nothing. */
export const asText = (value: unknown): string => (typeof value === "string" ? value : "");
/** A prop as the list of strings a component draws; other members are dropped. */
export const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
