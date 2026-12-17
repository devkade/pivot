// Draws the A2UI surface the core stored with a Report. The catalog is the report macro: the lead first, then the
// Executor's own order (a body's blocks, or the fixed parts of a Report written before bodies existed), then the folded
// evidence. Nothing here is HTML: pictures are data, and the one file read goes through the host's confined route
// (parts/picture.tsx). The frame and its whole-surface fallback are shared with every other Pivot catalog in
// parts/surface.tsx.
import { SURFACE_CATALOGS } from "@pivot/extension-api/surface";
import { cx } from "../lib/cx.ts";
import { REPORT_TEXT_CLASS, SUMMARY_CLASS } from "../lib/classes.ts";
import { Markdown } from "./markdown.tsx";
import { type ReadFile, ReportPicture } from "./picture.tsx";
import { BeforeAfterBlock, ChangedBlock, CommandsBlock, EvidenceBlock, ObservationBlock, ProofBlock, Section, UnavailableBlock } from "./report-blocks.tsx";
import { asStrings, asText, isRecord, resolve, SurfaceFrame, valueAt, type ComponentProps, type Surface, type SurfaceRegistry } from "./surface.tsx";
import type { Entry, Picture, SurfaceComponent, SurfaceMessages, SurfaceUnreadable } from "../state/types.ts";

interface ReportContext {
  readonly omitLead: boolean;
  readonly ticketId: string | undefined;
  readonly readFile: ReadFile | undefined;
  readonly markdownKey: string;
}

function textOf(surface: Surface, component: SurfaceComponent, prop: string): string {
  return asText(resolve(surface, component[prop]));
}

function Next({ surface, component, context, nested }: ComponentProps<ReportContext>) {
  const question = textOf(surface, component, "question");
  const options = resolve(surface, component.options);
  if (!Array.isArray(options)) return null;
  const body = (
    <>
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
              {preview === undefined ? null : <ReportPicture picture={preview} ticketId={context.ticketId} readFile={context.readFile} />}
            </div>
          );
        })}
      </div>
    </>
  );
  return nested === true ? body : <Section title="다음">{body}</Section>;
}

/** Draws each component of the shared report catalog; `report-catalog.test.ts` compares the component list. */
export const REPORT_REGISTRY: SurfaceRegistry<ReportContext> = {
  Report: {
    draw({ surface, component, render }) {
      const children = resolve(surface, component.children);
      if (!Array.isArray(children)) return null;
      return (
        <div className="report-surface flex flex-col gap-2 [counter-reset:report-section]">
          {children.map((child) => (typeof child === "string" ? <div key={child}>{render(child)}</div> : null))}
        </div>
      );
    },
  },
  Lead: {
    draw({ surface, component, context }) {
      return context.omitLead ? null : (
        <div className={REPORT_TEXT_CLASS}>
          <Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} />
        </div>
      );
    },
  },
  How: {
    draw({ surface, component, context }) {
      return (
        <Section title="어떻게 했나">
          <div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} /></div>
        </Section>
      );
    },
  },
  // A body block of prose: Markdown in the order the Executor wrote it, not under a section title the console chose.
  Prose: {
    draw({ surface, component, context }) {
      return <div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} /></div>;
    },
  },
  // One section of a section body: its title, its summary and the children that draw its visuals and folded proof.
  Section: {
    draw({ surface, component, context, render }) {
      const children = resolve(surface, component.children);
      if (!Array.isArray(children)) return null;
      return (
        <Section title={textOf(surface, component, "title")} summary={textOf(surface, component, "summary")} cacheKey={`${context.markdownKey}:${component.id}`}>
          {children.map((child) => (typeof child === "string" ? <div key={child}>{render(child, true)}</div> : null))}
        </Section>
      );
    },
  },
  // A section's optional folded raw evidence: the proof block draws inside the fold.
  Proof: {
    draw({ surface, component, render }) {
      const children = resolve(surface, component.children);
      if (!Array.isArray(children)) return null;
      return <ProofBlock>{children.map((child) => (typeof child === "string" ? <div key={child}>{render(child, true)}</div> : null))}</ProofBlock>;
    },
  },
  Changed: {
    draw({ surface, component, nested }) {
      return <ChangedBlock bare={nested === true} lines={asStrings(resolve(surface, component.lines))} files={asStrings(resolve(surface, component.files))} />;
    },
  },
  Picture: {
    draw({ surface, component, context }) {
      const picture = resolve(surface, component.picture);
      if (!isRecord(picture) || typeof picture.type !== "string") return null;
      // The core validated this shape; an unknown picture type is named by the renderer rather than dropped.
      return <ReportPicture picture={picture as unknown as Picture} ticketId={context.ticketId} readFile={context.readFile} />;
    },
  },
  Commands: {
    draw({ surface, component, nested }) {
      const items = resolve(surface, component.items);
      if (!Array.isArray(items)) return null;
      const commands = items.flatMap((item) => (isRecord(item) ? [{ command: asText(item.command), output: asStrings(item.output) }] : []));
      return <CommandsBlock bare={nested === true} items={commands} />;
    },
  },
  BeforeAfter: {
    draw({ surface, component }) {
      return (
        <BeforeAfterBlock
          beforeLabel={textOf(surface, component, "beforeLabel")}
          before={textOf(surface, component, "before")}
          afterLabel={textOf(surface, component, "afterLabel")}
          after={textOf(surface, component, "after")}
        />
      );
    },
  },
  Observation: {
    draw({ surface, component }) {
      return <ObservationBlock claim={textOf(surface, component, "claim")} raw={textOf(surface, component, "raw")} />;
    },
  },
  Unavailable: {
    draw({ surface, component, context }) {
      return <UnavailableBlock text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} />;
    },
  },
  Evidence: {
    draw({ surface, component }) {
      return <EvidenceBlock text={textOf(surface, component, "text")} />;
    },
  },
  Next: { draw: Next },
  Differences: {
    draw({ surface, component, context }) {
      return (
        <Section title="차이">
          <div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} /></div>
        </Section>
      );
    },
  },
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
function boundPlain(messages: SurfaceMessages | undefined): { readonly text: string; readonly evidence?: string } {
  const data = messages?.find((message) => message.updateDataModel !== undefined)?.updateDataModel;
  const content = data === undefined ? undefined : valueAt(data.value ?? {}, "/content");
  const evidence = isRecord(content) ? content.evidence : undefined;
  return {
    text: isRecord(content) ? asText(content.lead) : "",
    ...(typeof evidence === "string" && evidence !== "" ? { evidence } : {}),
  };
}

/** Evidence is worker-supplied content, never a verification verdict. */
export function reportEvidence(report: NonNullable<Entry["report"]>): string | undefined {
  return report.evidence ?? boundPlain(report.surface?.messages).evidence;
}

/** A Report's structured parts, or the whole Report as text when the surface is outside this page's catalog. */
export function ReportSurface({ messages, unreadable, traceKey, text, evidence, ticketId, readFile, markdownKey = "", omitLead = false }: {
  readonly omitLead?: boolean;
  readonly messages: SurfaceMessages | undefined;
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
  return (
    <SurfaceFrame
      messages={messages}
      unreadable={unreadable}
      traceKey={traceKey}
      catalogId={SURFACE_CATALOGS.report}
      registry={REPORT_REGISTRY}
      context={{ ticketId, readFile, markdownKey, omitLead }}
      fallback={<Fallback text={omitLead ? "" : text ?? bound.text} evidence={evidence ?? bound.evidence} markdownKey={markdownKey} />}
    />
  );
}
