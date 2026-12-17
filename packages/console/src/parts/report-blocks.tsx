// A Report's detail blocks: the visual-first comparisons, raw observations, commands and changes. Each yes/no fold
// keeps the verbatim evidence one native disclosure away, while the claim, commands and short content stay readable.
import type { ReactNode } from "react";
import { cx } from "../lib/cx.ts";
import { SUMMARY_CLASS } from "../lib/classes.ts";
import { Markdown } from "./markdown.tsx";

/** One numbered part of the document (v29p's `.report-section`): the number counts within the Report's surface. */
export function Section({ title, summary, cacheKey, children }: { readonly title: string; readonly summary?: string; readonly cacheKey?: string; readonly children: ReactNode }) {
  return (
    <section className="surface-section report-section mt-4 flex flex-col gap-2 [counter-increment:report-section]">
      <h4 className="m-0 flex items-center gap-2 font-mono text-xs font-normal text-faint before:grid before:h-4 before:min-w-4 before:place-items-center before:rounded-full before:bg-block before:px-1 before:text-mute before:content-[counter(report-section)]">{title}</h4>
      {summary === undefined ? null : <div className="prose"><Markdown text={summary} cacheKey={cacheKey} /></div>}
      {children}
    </section>
  );
}

/** A section's optional folded raw evidence: the proof block stays one disclosure away inside its own fold. */
export function ProofBlock({ children }: { readonly children: ReactNode }) {
  return (
    <details className="report-fold" data-report-fold="proof">
      <summary className={SUMMARY_CLASS}>근거</summary>
      <div className="mt-1 flex flex-col gap-2">{children}</div>
    </details>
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

/** When a change is long enough to start folded: many diff lines, many paths, or a large excerpt. */
/** The thresholds past which a change folds so the first screen stays readable. */
export const LONG_CHANGE = { lines: 8, files: 4, chars: 600 } as const;
/** True when a change is long enough to start folded. */
export function isLongChange(lines: readonly string[], files: readonly string[]): boolean {
  return lines.length > LONG_CHANGE.lines || files.length > LONG_CHANGE.files || lines.join("\n").length + files.join("\n").length > LONG_CHANGE.chars;
}

const FOLD_PRE = "m-0 max-h-56 overflow-auto whitespace-pre-wrap rounded-sm border border-hair bg-page px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]";

/** A change block: short content stays visible, a long one starts folded with every line and path reachable. Inside a
 * section Report the section's own heading names it, so `bare` draws the content without a second numbered heading. */
export function ChangedBlock({ lines, files, bare = false }: { readonly lines: readonly string[]; readonly files: readonly string[]; readonly bare?: boolean }) {
  const pre = (
    <pre className="picture-lines m-0 overflow-x-auto rounded-sm border border-hair bg-page px-3 py-2">
      {lines.map((line, index) => {
        const tone = lineTone(line);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a picture's lines are positional in the source.
          <span key={index} className={tone === "" ? "picture-line" : `picture-line ${tone}`}>{line}</span>
        );
      })}
    </pre>
  );
  const fileList = files.length === 0 ? null : (
    <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono text-xs text-mute">
      {files.map((file) => <code key={file} className="rounded-sm bg-block px-1">{file}</code>)}
    </div>
  );
  const body = isLongChange(lines, files) ? (
    <details className="report-fold" data-report-fold="changed">
      <summary className={cx(SUMMARY_CLASS, "gap-2")}>
        <span>변경 내용 보기</span>
        <span className="ml-auto font-mono text-xs text-faint">{`${lines.length}줄${files.length === 0 ? "" : ` · 파일 ${files.length}개`}`}</span>
      </summary>
      <div className="mt-1 flex flex-col gap-2">{pre}{fileList}</div>
    </details>
  ) : (
    <>{pre}{fileList}</>
  );
  return bare ? body : <Section title="바뀐 것">{body}</Section>;
}

/** Commands and their observed output, each command folded behind its `$ command` summary. Inside a section Report the
 * section's own heading names it, so `bare` draws the command folds without a second numbered heading. */
export function CommandsBlock({ items, bare = false }: { readonly items: readonly { readonly command: string; readonly output: readonly string[] }[]; readonly bare?: boolean }) {
  const body = (
    <div className="flex flex-col gap-2">
      {items.map((item, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: commands are positional in the source.
        <details key={index} className="report-fold" data-report-fold="command">
          <summary className={cx(SUMMARY_CLASS, "min-w-0 gap-2")}>
            <code className="min-w-0 truncate rounded-sm bg-block px-1 font-mono text-xs text-ink" title={item.command}>{`$ ${item.command}`}</code>
            <span className="ml-auto flex-none font-mono text-xs text-faint">{`${item.output.length}줄`}</span>
          </summary>
          <pre className={cx(FOLD_PRE, "mt-1")}>
            {item.output.length === 0
              ? <span className="picture-line">출력 없음</span>
              : item.output.map((line, at) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a command's output is positional in the source.
                  <span key={at} className="picture-line">{line}</span>
                ))}
          </pre>
        </details>
      ))}
    </div>
  );
  return bare ? body : <Section title="검증">{body}</Section>;
}

/** The global evidence fold; its content is the complete remaining verbatim proof. */
export function EvidenceBlock({ text }: { readonly text: string }) {
  return (
    <details className="report-evidence">
      <summary className={SUMMARY_CLASS}>근거</summary>
      <pre className="m-0 max-h-40 overflow-auto whitespace-pre-wrap rounded-sm bg-paper px-3 py-2 font-mono text-xs leading-[1.6] [word-break:break-word]">{text}</pre>
    </details>
  );
}

/** One observation: its claim stays visible while the verbatim source and output stay one disclosure away. */
/** One observation: its claim stays visible while the verbatim source and output stay folded. */
export function ObservationBlock({ claim, raw }: { readonly claim: string; readonly raw: string }) {
  const lineCount = raw === "" ? 0 : raw.split("\n").length;
  return (
    <div className="report-observation flex flex-col gap-1" data-report-observation>
      <p className="m-0 text-sm leading-[1.6] text-ink"><strong>{claim}</strong></p>
      <details className="report-fold" data-report-fold="observation">
        <summary className={cx(SUMMARY_CLASS, "gap-2")}>
          <span>관찰 원문 보기</span>
          <span className="ml-auto font-mono text-xs text-faint">{`${lineCount}줄`}</span>
        </summary>
        <pre className={cx(FOLD_PRE, "mt-1")}>{raw}</pre>
      </details>
    </div>
  );
}

/** A completion preview's before/after literal frames: side by side when wide, stacked on a phone. */
/** A completion preview comparison of two labelled literal frames. */
export function BeforeAfterBlock({ beforeLabel, before, afterLabel, after }: {
  readonly beforeLabel: string;
  readonly before: string;
  readonly afterLabel: string;
  readonly after: string;
}) {
  const frames = [
    { label: beforeLabel, text: before },
    { label: afterLabel, text: after },
  ];
  return (
    <div className="report-comparison grid gap-2 desktop:grid-cols-2" data-report-comparison>
      {frames.map((frame) => (
        <section key={frame.label} className="flex min-w-0 flex-col gap-1 rounded-sm border border-hair bg-page p-2" aria-label={frame.label}>
          <h5 className="m-0 font-mono text-xs font-semibold text-mute">{frame.label}</h5>
          <pre className="m-0 overflow-x-auto whitespace-pre-wrap rounded-sm bg-paper px-2 py-1 font-mono text-xs leading-[1.6] text-ink [word-break:break-word]">{frame.text}</pre>
        </section>
      ))}
    </div>
  );
}

/** Explicit honest absence of visual evidence: a note, never a fabricated picture. */
/** Explicit honest absence of visual evidence: a note, never a picture. */
export function UnavailableBlock({ text, cacheKey }: { readonly text: string; readonly cacheKey: string }) {
  return (
    <div className="report-unavailable flex flex-col gap-1 rounded-sm border border-dashed border-hair bg-page px-3 py-2 text-sm text-ink" role="note" data-report-unavailable>
      <span className="font-mono text-xs text-mute">시각 자료 없음</span>
      <div className="prose"><Markdown text={text} cacheKey={cacheKey} /></div>
    </div>
  );
}
