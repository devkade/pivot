// Draws the A2UI surface the core stored with a Report. The catalog is the report macro: the lead first, then the
// Executor's own order (a body's blocks, or the fixed parts of a Report written before bodies existed), then the folded
// evidence. Nothing here is HTML: pictures are data, and the one file read goes through the host's confined route
// (parts/picture.tsx). The frame and its whole-surface fallback are shared with every other Pivot catalog in
// parts/surface.tsx.
import type { ReactNode } from "react";
import { cx } from "../lib/cx.ts";
import { REPORT_TEXT_CLASS, SUMMARY_CLASS } from "../lib/classes.ts";
import { Markdown } from "./markdown.tsx";
import { type ReadFile, ReportPicture } from "./picture.tsx";
import { asStrings, asText, isRecord, resolve, SurfaceFrame, valueAt, type ComponentProps, type Surface, type SurfaceRegistry } from "./surface.tsx";
import type { Entry, Picture, SurfaceComponent, SurfaceMessages, SurfaceUnreadable } from "../state/types.ts";

const REPORT_CATALOG = "https://example.org/pivot/catalogs/report/v1";

interface ReportContext {
  readonly ticketId: string | undefined;
  readonly readFile: ReadFile | undefined;
  readonly markdownKey: string;
  /** What the document draws right under the lead (v29p: the gate and the questions). */
  readonly afterLead: ReactNode;
}

/** One numbered part of the document (v29p's `.report-section`): the number counts within the Report's surface. */
function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="surface-section report-section mt-4 flex flex-col gap-2 [counter-increment:report-section]">
      <h4 className="m-0 flex items-center gap-2 font-mono text-xs font-normal text-faint before:grid before:h-4 before:min-w-4 before:place-items-center before:rounded-full before:bg-block before:px-1 before:text-mute before:content-[counter(report-section)]">{title}</h4>
      {children}
    </section>
  );
}

/** A diff/tree line's tone, the same marks the picture renderer uses. */
function lineTone(line: string): string {
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  if (line.startsWith("~")) return "mod";
  if (line.startsWith("?")) return "hold";
  return "";
}

function textOf(surface: Surface, component: SurfaceComponent, prop: string): string {
  return asText(resolve(surface, component[prop]));
}

function Changed({ surface, component }: ComponentProps<ReportContext>) {
  const lines = asStrings(resolve(surface, component.lines));
  const files = asStrings(resolve(surface, component.files));
  return (
    <Section title="바뀐 것">
      <pre className="picture-lines m-0 overflow-x-auto rounded-sm border border-hair bg-page px-3 py-2">
        {lines.map((line, index) => {
          const tone = lineTone(line);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a picture's lines are positional in the source.
            <span key={index} className={tone === "" ? "picture-line" : `picture-line ${tone}`}>{line}</span>
          );
        })}
      </pre>
      {files.length === 0 ? null : (
        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-mute">
          {files.map((file) => <code key={file} className="rounded-sm bg-block px-1">{file}</code>)}
        </div>
      )}
    </Section>
  );
}

function Commands({ surface, component }: ComponentProps<ReportContext>) {
  const items = resolve(surface, component.items);
  if (!Array.isArray(items)) return null;
  return (
    <Section title="검증">
      <div className="flex flex-col gap-2">
        {items.map((item, index) => {
          if (!isRecord(item)) return null;
          const command = asText(item.command);
          const output = asStrings(item.output);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: commands are positional in the source.
            <pre key={index} className="picture-lines m-0 overflow-x-auto rounded-sm border border-hair bg-page px-3 py-2">
              <span className="picture-line cmd">{`$ ${command}`}</span>
              {output.map((line, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a command's output is positional in the source.
                <span key={at} className="picture-line">{line}</span>
              ))}
            </pre>
          );
        })}
      </div>
    </Section>
  );
}

function Next({ surface, component, context }: ComponentProps<ReportContext>) {
  const question = textOf(surface, component, "question");
  const options = resolve(surface, component.options);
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
              {preview === undefined ? null : <ReportPicture picture={preview} ticketId={context.ticketId} readFile={context.readFile} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/** The report catalog's components and the props each draws. `report-catalog.test.ts` compares both lists with core's. */
export const REPORT_REGISTRY: SurfaceRegistry<ReportContext> = {
  Report: {
    props: ["children"],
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
    props: ["text"],
    draw({ surface, component, context }) {
      return (
        <>
          <div className={REPORT_TEXT_CLASS}>
            <Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} />
          </div>
          {context.afterLead}
        </>
      );
    },
  },
  How: {
    props: ["text"],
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
    props: ["text"],
    draw({ surface, component, context }) {
      return <div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${context.markdownKey}:${component.id}`} /></div>;
    },
  },
  Changed: { props: ["lines", "files"], draw: Changed },
  Picture: {
    props: ["picture"],
    draw({ surface, component, context }) {
      const picture = resolve(surface, component.picture);
      if (!isRecord(picture) || typeof picture.type !== "string") return null;
      // The core validated this shape; an unknown picture type is named by the renderer rather than dropped.
      return <ReportPicture picture={picture as unknown as Picture} ticketId={context.ticketId} readFile={context.readFile} />;
    },
  },
  Commands: { props: ["items"], draw: Commands },
  Evidence: {
    props: ["text"],
    draw({ surface, component }) {
      return (
        <details className="report-evidence">
          <summary className={SUMMARY_CLASS}>근거</summary>
          <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]">{textOf(surface, component, "text")}</pre>
        </details>
      );
    },
  },
  Next: { props: ["question", "options"], draw: Next },
  Differences: {
    props: ["text"],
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
function Fallback({ text, evidence, markdownKey, afterLead }: { readonly text: string; readonly evidence?: string; readonly markdownKey: string; readonly afterLead: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <div className={REPORT_TEXT_CLASS}><Markdown text={text} cacheKey={`${markdownKey}:fallback`} /></div>
      {afterLead}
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
export function ReportSurface({ messages, unreadable, traceKey, text, evidence, ticketId, readFile, markdownKey = "", afterLead }: {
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
  /** What a Report's document draws right under the lead, before the sections. */
  readonly afterLead?: ReactNode;
}) {
  const bound = boundPlain(messages);
  return (
    <SurfaceFrame
      messages={messages}
      unreadable={unreadable}
      traceKey={traceKey}
      catalogId={REPORT_CATALOG}
      registry={REPORT_REGISTRY}
      context={{ ticketId, readFile, markdownKey, afterLead }}
      fallback={<Fallback text={text ?? bound.text} evidence={evidence ?? bound.evidence} markdownKey={markdownKey} afterLead={afterLead} />}
    />
  );
}
