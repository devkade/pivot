// Draws the A2UI surface the core stored with a Report. The core already validated the catalog and the data; this file
// resolves the surface's @path bindings, checks the component names once, and falls back to the Report's summary as a
// whole if anything is outside the catalog. Nothing here is HTML: pictures are data, and the one file read goes through
// the host's confined route (parts/picture.tsx).
import type { ReactNode } from "react";
import { cx } from "../lib/cx.ts";
import { Markdown } from "./markdown.tsx";
import { type ReadFile, ReportPicture } from "./picture.tsx";
import type { Picture, SurfaceComponent, SurfaceMessages, SurfacePath, SurfaceValue } from "../state/types.ts";

const REPORT_CATALOG = "https://example.org/pivot/catalogs/report/v1";
const MAX_COMPONENTS = 128;

const KNOWN: Readonly<Record<string, true>> = { Report: true, Lead: true, How: true, Changed: true, Picture: true, Commands: true, Evidence: true, Next: true, Differences: true };

interface Surface {
  readonly data: SurfaceValue;
  readonly components: ReadonlyMap<string, SurfaceComponent>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isPath = (value: unknown): value is SurfacePath => isRecord(value) && typeof value["@path"] === "string";
const asText = (value: unknown): string => (typeof value === "string" ? value : "");
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);

/** One path in the data model. The core wrote absolute pointers; a relative or malformed one resolves to nothing. */
function valueAt(data: SurfaceValue, path: string): SurfaceValue | undefined {
  if (path === "" || path === "/") return data;
  if (!path.startsWith("/")) return undefined;
  let current: SurfaceValue | undefined = data;
  for (const segment of path.slice(1).split("/")) {
    const key = segment.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(current)) {
      const index = /^\d+$/.test(key) ? Number(key) : -1;
      current = index >= 0 ? current[index] : undefined;
    } else if (isRecord(current)) {
      current = current[key] as SurfaceValue | undefined;
    } else return undefined;
  }
  return current;
}

function resolve(surface: Surface, value: unknown): unknown {
  if (isPath(value)) return valueAt(surface.data, value["@path"]);
  return value;
}

/** The messages a stored Report carries, or undefined when they are not the one Report surface this page knows. */
function surfaceOf(messages: SurfaceMessages | undefined): Surface | undefined {
  if (messages === undefined || messages.length !== 3) return undefined;
  const create = messages.find((message) => message.createSurface !== undefined)?.createSurface;
  const update = messages.find((message) => message.updateComponents !== undefined)?.updateComponents;
  const data = messages.find((message) => message.updateDataModel !== undefined)?.updateDataModel;
  if (create === undefined || update === undefined || data === undefined) return undefined;
  if (create.catalogId !== REPORT_CATALOG || update.surfaceId !== create.surfaceId || data.surfaceId !== create.surfaceId) return undefined;
  const components = new Map<string, SurfaceComponent>();
  for (const component of update.components) {
    if (components.has(component.id) || KNOWN[component.component] !== true) return undefined;
    components.set(component.id, component);
  }
  if (components.size === 0 || components.size > MAX_COMPONENTS || !components.has("root")) return undefined;
  // Every binding the core wrote must resolve. A surface with a dangling path is not half-drawn: it is dropped whole.
  for (const component of components.values()) {
    for (const value of Object.values(component)) {
      if (isPath(value) && valueAt(data.value ?? {}, value["@path"]) === undefined) return undefined;
    }
  }
  // The root must reach every component it names; a missing child is the whole surface's problem, not one section's.
  const seen = new Set<string>();
  const visit = (id: string, depth: number): boolean => {
    if (depth > 8 || seen.has(id)) return false;
    const component = components.get(id);
    if (component === undefined) return false;
    seen.add(id);
    const children = resolve({ data: data.value ?? {}, components }, component.children);
    if (children === undefined) return true;
    if (!Array.isArray(children) || children.some((child) => typeof child !== "string")) return false;
    return children.every((child) => visit(child, depth + 1));
  };
  if (!visit("root", 0)) return undefined;
  return { data: data.value ?? {}, components };
}

function textOf(surface: Surface, component: SurfaceComponent, prop: string): string {
  return asText(resolve(surface, component[prop]));
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="surface-section flex flex-col gap-1">
      <h4 className="m-0 text-xs font-semibold text-mute">{title}</h4>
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

function Changed({ surface, component }: { readonly surface: Surface; readonly component: SurfaceComponent }) {
  const lines = asStrings(resolve(surface, component.lines));
  const files = asStrings(resolve(surface, component.files));
  return (
    <Section title="변경">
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

function Commands({ surface, component }: { readonly surface: Surface; readonly component: SurfaceComponent }) {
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

function Next({ surface, component, readFile, ticketId }: { readonly surface: Surface; readonly component: SurfaceComponent; readonly readFile: ReadFile | undefined; readonly ticketId: string | undefined }) {
  const question = textOf(surface, component, "question");
  const options = resolve(surface, component.options);
  if (!Array.isArray(options)) return null;
  return (
    <Section title="다음 선택">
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
              {preview === undefined ? null : <ReportPicture picture={preview} ticketId={ticketId} readFile={readFile} />}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function node(surface: Surface, component: SurfaceComponent, readFile: ReadFile | undefined, ticketId: string | undefined, markdownKey: string): ReactNode {
  switch (component.component) {
    case "Report": {
      const children = resolve(surface, component.children);
      if (!Array.isArray(children)) return null;
      return (
        <div className="report-surface flex flex-col gap-2">
          {children.map((child) => {
            if (typeof child !== "string") return null;
            const found = surface.components.get(child);
            return found === undefined ? null : <div key={child}>{node(surface, found, readFile, ticketId, markdownKey)}</div>;
          })}
        </div>
      );
    }
    case "Lead":
      return <div className="report-text prose [word-break:break-word] leading-[1.6]"><Markdown text={textOf(surface, component, "text")} cacheKey={`${markdownKey}:${component.id}`} /></div>;
    case "How":
      return <Section title="방법"><div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${markdownKey}:${component.id}`} /></div></Section>;
    case "Changed":
      return <Changed surface={surface} component={component} />;
    case "Picture": {
      const picture = resolve(surface, component.picture);
      if (!isRecord(picture) || typeof picture.type !== "string") return null;
      // The core validated this shape; the picture renderer draws only the kinds it knows and hides an unknown one.
      const drawn = picture as unknown as Picture;
      return <ReportPicture picture={drawn} ticketId={ticketId} readFile={readFile} />;
    }
    case "Commands":
      return <Commands surface={surface} component={component} />;
    case "Evidence":
      return (
        <details className="report-evidence">
          <summary className="flex min-h-(--target) cursor-pointer items-center text-xs text-mute">근거</summary>
          <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]">{textOf(surface, component, "text")}</pre>
        </details>
      );
    case "Next":
      return <Next surface={surface} component={component} readFile={readFile} ticketId={ticketId} />;
    case "Differences":
      return <Section title="브리프와 차이"><div className="prose"><Markdown text={textOf(surface, component, "text")} cacheKey={`${markdownKey}:${component.id}`} /></div></Section>;
    default:
      return null;
  }
}

/** The summary and evidence a surface cannot draw: the whole surface is dropped, never a section of it. */
function Fallback({ text, evidence, markdownKey }: { readonly text: string; readonly evidence?: string; readonly markdownKey: string }) {
  return (
    <div className="flex flex-col gap-2">
      <div className="report-text prose [word-break:break-word] leading-[1.6]"><Markdown text={text} cacheKey={`${markdownKey}:fallback`} /></div>
      {evidence === undefined ? null : (
        <details className="report-evidence">
          <summary className="flex min-h-(--target) cursor-pointer items-center text-xs text-mute">근거</summary>
          <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]">{evidence}</pre>
        </details>
      )}
      <p className="m-0 text-xs text-faint">구조화된 부분을 표시할 수 없습니다. 요약과 근거는 그대로 남습니다.</p>
    </div>
  );
}

/** A Report's structured parts, or the whole Report as text when the surface is outside this page's catalog. */
export function ReportSurface({ messages, text, evidence, ticketId, readFile, markdownKey = "" }: {
  readonly messages: SurfaceMessages | undefined;
  readonly text: string;
  readonly evidence?: string;
  readonly ticketId?: string;
  readonly readFile?: ReadFile;
  readonly markdownKey?: string;
}) {
  const surface = surfaceOf(messages);
  if (surface === undefined) return <Fallback text={text} evidence={evidence} markdownKey={markdownKey} />;
  const root = surface.components.get("root");
  if (root === undefined) return <Fallback text={text} evidence={evidence} markdownKey={markdownKey} />;
  return <>{node(surface, root, readFile, ticketId, markdownKey)}</>;
}
