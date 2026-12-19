// Draws the A2UI surface the core stored with a Report. The catalog is the report macro: the lead first, then the
// Executor's own order (a body's blocks, or the fixed parts of a Report written before bodies existed), then the folded
// evidence. Each component is an `@a2ui/react` implementation over its `@pivot/a2ui` schema, so the bound props arrive
// resolved and the surface is drawn by the shared frame in parts/a2ui.tsx. Nothing here is HTML: pictures are data, and
// the one file read goes through the host's confined route (parts/picture.tsx).
import { createContext, useContext } from "react";
import { createComponentImplementation } from "@a2ui/react";
import { Catalog } from "@a2ui/web_core";
import { REPORT_COMPONENTS } from "@pivot/a2ui";
import { SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import { cx } from "../lib/cx.ts";
import { REPORT_TEXT_CLASS, SUMMARY_CLASS } from "../lib/classes.ts";
import { A2uiFrame, type SurfaceCatalog } from "./a2ui.tsx";
import { Markdown } from "./markdown.tsx";
import { type ReadFile, ReportPicture } from "./picture.tsx";
import { BeforeAfterBlock, ChangedBlock, CommandsBlock, EvidenceBlock, ObservationBlock, Section, UnavailableBlock } from "./report-blocks.tsx";
import { asStrings, asText, isRecord } from "./surface.tsx";
import type { SurfaceMessage } from "@pivot/a2ui";
import type { Entry, Picture, StoredSurface, SurfaceUnreadable } from "../state/types.ts";

interface ReportContext {
  readonly omitLead: boolean;
  readonly ticketId: string | undefined;
  readonly readFile: ReadFile | undefined;
  readonly markdownKey: string;
}

/** What a Report component reads beside its resolved props: the Ticket its pictures resolve in, and the row's key. */
const ReportDraw = createContext<ReportContext>({ omitLead: false, ticketId: undefined, readFile: undefined, markdownKey: "" });

/** The Next block: the question asked and the choices offered, with any choice's preview picture. */
function NextDraw({ props }: { readonly props: Record<string, unknown> }) {
  const draw = useContext(ReportDraw);
  const question = asText(props.question);
  const options = props.options;
  if (!Array.isArray(options)) return null;
  return (
    <Section title="다음">
      <p className="m-0 text-sm text-ink">{question}</p>
      <div className="flex flex-col gap-1">
        {options.map((option, index) => {
          if (!isRecord(option)) return null;
          const label = asText(option.label);
          const result = asText(option.result);
          const recommended = option.recommended === true;
          const preview = isRecord(option.preview) && typeof option.preview.type === "string" ? (option.preview as unknown as Picture) : undefined;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: options are positional in the source.
            <div key={index} className={cx("flex flex-col gap-1 rounded-sm border px-2 py-1 text-sm", recommended ? "border-brand bg-page" : "border-hair bg-paper")}>
              <div className="flex items-baseline gap-2">
                <span className="font-semibold text-ink">{label}</span>
                <span className="min-w-0 flex-1 text-mute">{result}</span>
                {recommended ? <span className="rounded-full bg-brand px-1.5 font-mono text-xs text-on-brand">추천</span> : null}
              </div>
              {preview === undefined ? null : <ReportPicture picture={preview} ticketId={draw.ticketId} readFile={draw.readFile} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/** The Report catalog's components as `@a2ui/react` implementations, by the catalog's component names. */
export const REPORT_REGISTRY = {
  Report: createComponentImplementation(REPORT_COMPONENTS.Report, ({ props, buildChild }) => {
    const children = props.children;
    if (!Array.isArray(children)) return null;
    return (
      <div className="report-surface flex flex-col gap-2 [counter-reset:report-section]">
        {children.map((child) => (typeof child === "string" ? <div key={child}>{buildChild(child)}</div> : null))}
      </div>
    );
  }),
  Lead: createComponentImplementation(REPORT_COMPONENTS.Lead, ({ props, context }) => {
    const draw = useContext(ReportDraw);
    return draw.omitLead ? null : (
      <div className={REPORT_TEXT_CLASS}>
        <Markdown text={asText(props.text)} cacheKey={`${draw.markdownKey}:${context.componentModel.id}`} />
      </div>
    );
  }),
  How: createComponentImplementation(REPORT_COMPONENTS.How, ({ props, context }) => {
    const draw = useContext(ReportDraw);
    return (
      <Section title="어떻게 했나">
        <div className="prose"><Markdown text={asText(props.text)} cacheKey={`${draw.markdownKey}:${context.componentModel.id}`} /></div>
      </Section>
    );
  }),
  // A body block of prose: Markdown in the order the Executor wrote it, not under a section title the console chose.
  Prose: createComponentImplementation(REPORT_COMPONENTS.Prose, ({ props, context }) => {
    const draw = useContext(ReportDraw);
    return <div className="prose"><Markdown text={asText(props.text)} cacheKey={`${draw.markdownKey}:${context.componentModel.id}`} /></div>;
  }),
  Changed: createComponentImplementation(REPORT_COMPONENTS.Changed, ({ props }) => (
    <ChangedBlock lines={asStrings(props.lines)} files={asStrings(props.files)} />
  )),
  Picture: createComponentImplementation(REPORT_COMPONENTS.Picture, ({ props }) => {
    const draw = useContext(ReportDraw);
    const picture = props.picture;
    if (!isRecord(picture) || typeof picture.type !== "string") return null;
    // The core validated this shape; an unknown picture type is named by the renderer rather than dropped.
    return <ReportPicture picture={picture as unknown as Picture} ticketId={draw.ticketId} readFile={draw.readFile} />;
  }),
  Commands: createComponentImplementation(REPORT_COMPONENTS.Commands, ({ props }) => {
    const items = props.items;
    if (!Array.isArray(items)) return null;
    const commands = items.flatMap((item) => (isRecord(item) ? [{ command: asText(item.command), output: asStrings(item.output) }] : []));
    return <CommandsBlock items={commands} />;
  }),
  BeforeAfter: createComponentImplementation(REPORT_COMPONENTS.BeforeAfter, ({ props }) => (
    <BeforeAfterBlock
      beforeLabel={asText(props.beforeLabel)}
      before={asText(props.before)}
      afterLabel={asText(props.afterLabel)}
      after={asText(props.after)}
    />
  )),
  Observation: createComponentImplementation(REPORT_COMPONENTS.Observation, ({ props }) => (
    <ObservationBlock claim={asText(props.claim)} raw={asText(props.raw)} />
  )),
  Unavailable: createComponentImplementation(REPORT_COMPONENTS.Unavailable, ({ props, context }) => {
    const draw = useContext(ReportDraw);
    return <UnavailableBlock text={asText(props.text)} cacheKey={`${draw.markdownKey}:${context.componentModel.id}`} />;
  }),
  Evidence: createComponentImplementation(REPORT_COMPONENTS.Evidence, ({ props }) => <EvidenceBlock text={asText(props.text)} />),
  Next: createComponentImplementation(REPORT_COMPONENTS.Next, NextDraw),
  Differences: createComponentImplementation(REPORT_COMPONENTS.Differences, ({ props, context }) => {
    const draw = useContext(ReportDraw);
    return (
      <Section title="차이">
        <div className="prose"><Markdown text={asText(props.text)} cacheKey={`${draw.markdownKey}:${context.componentModel.id}`} /></div>
      </Section>
    );
  }),
};

/** The Report catalog the page draws with: the Console's implementations over the shared `@pivot/a2ui` schemas. */
export const reportCatalog: SurfaceCatalog = {
  name: "report",
  catalog: new Catalog(SURFACE_CATALOGS.report, "1.0", Object.values(REPORT_REGISTRY)),
};

/** The summary and evidence a surface cannot draw: the whole surface is dropped, never a section of it. */
function Fallback({ text, evidence, markdownKey }: { readonly text: string; readonly evidence?: string; readonly markdownKey: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className={REPORT_TEXT_CLASS}><Markdown text={text} cacheKey={`${markdownKey}:fallback`} /></div>
      {evidence === undefined ? null : (
        <details className="report-evidence">
          <summary className={SUMMARY_CLASS}>근거</summary>
          <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]">{evidence}</pre>
        </details>
      )}
      <p className="m-0 text-xs text-faint">구조화된 부분을 표시할 수 없습니다. 요약과 근거는 그대로 남습니다.</p>
    </div>
  );
}

/** The lead and evidence a stored surface binds, for a whole-surface fallback that carries no plain copy of its own. */
function boundPlain(messages: StoredSurface | undefined): { readonly text: string; readonly evidence?: string } {
  const value = (messages as readonly SurfaceMessage[] | undefined)?.reduce<unknown>((found, message) => found ?? ("updateDataModel" in message ? message.updateDataModel.value : undefined), undefined);
  const content = isRecord(value) ? value.content : undefined;
  const evidence = isRecord(content) ? content.evidence : undefined;
  return {
    text: isRecord(content) ? asText(content.lead) : "",
    ...(typeof evidence === "string" && evidence !== "" ? { evidence } : {}),
  };
}

/** Evidence is worker-supplied content, never a verification verdict. */
export function hasReportEvidence(report: NonNullable<Entry["report"]>): boolean {
  const messages = report.surface?.messages as readonly SurfaceMessage[] | undefined;
  if (report.evidence?.trim() || boundPlain(messages).evidence?.trim()) return true;
  if (messages === undefined) return report.picture !== undefined;
  return messages.some((message) => "updateComponents" in message && message.updateComponents.components.some(
    ({ component }) => component === "Picture" || component === "Observation" || component === "Changed" || component === "Commands",
  ));
}

/** A Report's structured parts, or the whole Report as text when the surface is outside this page's catalog. */
export function ReportSurface({ messages, unreadable, traceKey, text, evidence, ticketId, readFile, markdownKey = "", omitLead = false }: {
  readonly omitLead?: boolean;
  readonly messages: StoredSurface | undefined;
  /** The core refused the stored surface: its id and why, never its payload. */
  readonly unreadable?: SurfaceUnreadable;
  /** The Report's own key, so the fallback trace names one Report and not a shared surface id. */
  readonly traceKey?: string;
  readonly text?: string;
  readonly evidence?: string;
  readonly ticketId?: string;
  readonly readFile?: ReadFile;
  readonly markdownKey?: string;
}) {
  const bound = boundPlain(messages);
  const context: ReportContext = { ticketId, readFile, markdownKey, omitLead };
  return (
    <A2uiFrame
      messages={messages}
      unreadable={unreadable}
      traceKey={traceKey}
      surface={reportCatalog}
      Context={ReportDraw}
      value={context}
      fallback={<Fallback text={omitLead ? "" : text ?? bound.text} evidence={evidence ?? bound.evidence} markdownKey={markdownKey} />}
    />
  );
}
