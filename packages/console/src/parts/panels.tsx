import { type Ref, useLayoutEffect, useRef } from "react";
import { cx } from "../lib/cx.ts";
import { useStore, useStoreEvent } from "../lib/hooks.ts";
import type { Actions } from "../state/actions/index.ts";
import { Extensions } from "./extensions.tsx";
import { Jobs } from "./jobs.tsx";
import { Models } from "./models.tsx";

const SECTIONS = [
  { id: "jobs", label: "작업", Content: Jobs },
  { id: "models", label: "모델", Content: Models },
  { id: "extensions", label: "Extension", Content: Extensions },
] as const;

type PanelTab = (typeof SECTIONS)[number]["id"];
type Refresh = () => Promise<void>;

export interface PanelSectionProps {
  readonly api: Actions["request"];
  readonly announce: Actions["announce"];
  readonly modelSaved: Actions["modelSaved"];
  readonly ref: Ref<Refresh>;
}

/** The tab a stored id names, or the first when nothing (or a tab since removed) was stored. */
const panelTabOf = (id: string | undefined): PanelTab => (SECTIONS.find((section) => section.id === id) ?? SECTIONS[0]).id;

export function Panels() {
  const { state, actions } = useStore("panel");
  const chosen = panelTabOf(state.panelTab);
  const jobs = useRef<Refresh>(null);
  const models = useRef<Refresh>(null);
  const extensions = useRef<Refresh>(null);
  const refreshes = { jobs, models, extensions };

  // The event, not the render, asks for a read: React may batch several panel emits into one commit.
  function refreshChosen() {
    if (state.panelOpen) void refreshes[panelTabOf(state.panelTab)].current?.();
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: Initial read only; individual panel events handle the rest.
  useLayoutEffect(refreshChosen, []);
  useStoreEvent("panel", refreshChosen);

  return (
    <>
      <header className="panel-head flex h-10 items-center justify-between gap-2 border-b border-solid border-hair bg-chrome pr-2 pl-3 font-mono text-xs leading-auto text-mute">
        <span className="panel-title">패널</span>
        <button type="button" className="panel-close grid place-items-center rounded-sm text-base leading-none text-mute hover:bg-block hover:text-ink" title="닫기 (Esc)" aria-label="패널 닫기" onClick={() => actions.setPanelOpen(false)}>
          ×
        </button>
      </header>
      <div className="panel-tabs flex gap-1 border-b border-solid border-hair bg-chrome px-2 pt-1" role="tablist" aria-label="패널 탭">
        {SECTIONS.map(({ id, label }) => (
          <button
            key={id}
            id={`panel-tab-${id}`}
            type="button"
            className={cx("panel-tab -mb-px border-b-2 border-solid px-2 py-1 text-xs", chosen === id ? "active border-ink text-ink" : "border-transparent text-mute hover:text-ink")}
            role="tab"
            aria-selected={chosen === id}
            onClick={() => actions.selectPanelTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="panel-body flex-1 overflow-y-auto p-4">
        {SECTIONS.map(({ id, Content }) => (
          <section key={id} className="panel-section" id={`panel-${id}`} role="tabpanel" aria-labelledby={`panel-tab-${id}`} hidden={chosen !== id}>
            <Content ref={refreshes[id]} api={actions.request} announce={actions.announce} modelSaved={actions.modelSaved} />
          </section>
        ))}
      </div>
    </>
  );
}
