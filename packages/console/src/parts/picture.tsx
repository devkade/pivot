// A Report's picture, drawn from the data the core validated. Nothing here is HTML: text lines, boxes, an SVG built from
// numbers, and sanitized Pele SVG. A file picture is the one thing read from disk, through the host's
// confined route, and it is shown in a frame that runs no script. An image or a document in it opens large over the
// page (`picture-zoom.tsx`), because a card is too narrow to read a screenshot.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatRoute } from "../state/route.ts";
import type { Picture, TicketFile } from "../state/types.ts";
import { InlineMarkdown, TableWrap } from "./markdown.tsx";
import { DiagramZoom, imageLarge, type Large, PictureViewer } from "./picture-zoom.tsx";
import { PeleDiagram, type DrawnDiagram } from "./pele.tsx";
import { structureSource, structureText } from "./structure-source.ts";
import { Icon } from "./icons.tsx";

export type ReadFile = (ticketId: string, path: string) => Promise<TicketFile>;

const SEQUENCE_ROW = 38;
const ACTOR_HEIGHT = 32;
const DIAGRAM_MIN_WIDTH = 390;
// A sequence needs room for its actor boxes, not a full phone width: two actors fit a phone card without scrolling.
const SEQUENCE_MIN_WIDTH = 330;

const clip = (text: string, max: number): string => (text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`);

/**
 * One picture with the way back to its text: diagrams always offer the same data as lines. A diagram's toggle is the
 * `</>` mark a person reads as "the code behind this", and its name stays "원문 보기" while `aria-pressed` says which of
 * the two views is showing, so a screen reader hears one button that is on or off rather than a button that renames
 * itself. A chart passes its own label, because switching it to a table is not reading source.
 */
function Figure({ kind, extra, children, toggle, shown, label }: { readonly kind: string; readonly extra?: string; readonly children: ReactNode; readonly toggle?: () => void; readonly shown?: "text" | "picture"; readonly label?: string }) {
  const name = label ?? "원문 보기";
  return (
    <figure className={`report-picture picture-${kind}${extra === undefined ? "" : ` ${extra}`}`} data-picture={kind}>
      {toggle !== undefined && shown !== undefined ? (
        <div className="picture-tools">
          <button type="button" className="picture-toggle" aria-pressed={shown === "text"} aria-label={name} title={name} onClick={toggle}>
            {label ?? <span aria-hidden="true">{"</>"}</span>}
          </button>
        </div>
      ) : null}
      {children}
    </figure>
  );
}

const TREE_TONE: Readonly<Record<string, string>> = { "+": "add", "-": "del", "~": "mod", "?": "hold" };
const TREE_MARK = /^[\s\u2502\u251c\u2514\u2500]*([+~?-])\s/;
const CHECK_OK = /^\s*\u2713/;
const CHECK_BAD = /^\s*\u2717/;

function lineTone(type: "tree" | "diff" | "code", line: string): string {
  if (type === "code") {
    if (line.startsWith("$ ")) return "cmd";
    if (CHECK_OK.test(line)) return "ok";
    if (CHECK_BAD.test(line)) return "bad";
    return "";
  }
  if (type === "diff") return line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : "";
  const mark = TREE_MARK.exec(line);
  return mark === null ? "" : (TREE_TONE[mark[1] ?? ""] ?? "");
}

function LinePicture({ picture }: { readonly picture: Extract<Picture, { readonly type: "tree" | "diff" | "code" }> }) {
  return (
    <Figure kind={picture.type}>
      <pre className="picture-lines">
        {picture.lines.map((line, index) => {
          const tone = lineTone(picture.type, line);
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: a picture's lines are positional in the source.
            <span key={index} className={tone === "" ? "picture-line" : `picture-line ${tone}`}>
              {line}
            </span>
          );
        })}
      </pre>
    </Figure>
  );
}

function SequencePicture({ picture }: { readonly picture: Extract<Picture, { readonly type: "sequence" }> }) {
  const [shown, setShown] = useState<"text" | "picture">("picture");
  const svgId = useId().replace(/[^A-Za-z0-9_-]/g, "");
  const actors = picture.actors;
  const width = Math.max(SEQUENCE_MIN_WIDTH, 128 * Math.max(1, actors.length) + 32);
  const step = (width - 32) / Math.max(1, actors.length);
  const center = actors.map((_, index) => 16 + step * (index + 0.5));
  const actorWidth = Math.min(168, Math.max(72, step - 12));
  const lineTop = 8 + ACTOR_HEIGHT + 12;
  const height = lineTop + picture.messages.length * SEQUENCE_ROW + 16;
  const at = new Map(actors.map((actor, index) => [actor, index]));
  const marker = `seq-arrow-${svgId}`;

  return (
    <Figure kind="sequence" shown={shown} toggle={() => setShown(shown === "text" ? "picture" : "text")}>
      {shown === "text" ? (
        <pre className="picture-lines">{picture.messages.map((message) => `${message.from} → ${message.to}: ${message.label}`).join("\n")}</pre>
      ) : (
        <DiagramZoom label="순서 그림">
          <svg role="img" aria-label="순서 그림" className="picture-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`}>
            <defs>
              <marker id={marker} markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="var(--soft)" />
              </marker>
            </defs>
            {actors.map((actor, index) => (
              <g key={actor}>
                <rect x={(center[index] ?? 0) - actorWidth / 2} y={8} width={actorWidth} height={ACTOR_HEIGHT} rx="4" fill="var(--page)" stroke="var(--soft)" />
                <text x={center[index]} y={8 + ACTOR_HEIGHT / 2 + 4} textAnchor="middle" fontSize="12" fill="var(--ink)">
                  {actor}
                </text>
                <line x1={center[index]} y1={8 + ACTOR_HEIGHT} x2={center[index]} y2={height - 16} stroke="var(--hair)" strokeDasharray="4 4" />
              </g>
            ))}
            {picture.messages.map((message, index) => {
              const y = lineTop + index * SEQUENCE_ROW;
              const from = center[at.get(message.from) ?? 0] ?? 16;
              const to = center[at.get(message.to) ?? 0] ?? 16;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a message is positional in the source.
                <g key={index}>
                  {message.from === message.to ? (
                    <path d={`M ${from} ${y - 6} h 28 v 16 h -28`} fill="none" stroke="var(--soft)" markerEnd={`url(#${marker})`} />
                  ) : (
                    <line x1={from} y1={y} x2={to} y2={y} stroke="var(--soft)" markerEnd={`url(#${marker})`} />
                  )}
                  <text x={message.from === message.to ? from + 34 : (from + to) / 2} y={y - 6} textAnchor={message.from === message.to ? "start" : "middle"} fontSize="12" fill="var(--mute)">
                    {message.from === message.to ? clip(message.label, 60) : clip(message.label, Math.max(6, Math.abs(to - from) / 7))}
                    <title>{message.label}</title>
                  </text>
                </g>
              );
            })}
          </svg>
        </DiagramZoom>
      )}
    </Figure>
  );
}

function SourceDiagram({ source, kind, description = source }: { readonly source: string; readonly kind: string; readonly description?: string }) {
  const [shown, setShown] = useState<"text" | "picture">("picture");
  // The draw the card already has, kept across the source view so going back paints the diagram, not the source again.
  const [drawn, setDrawn] = useState<DrawnDiagram>();
  const text = <pre className="picture-lines">{description}</pre>;
  return (
    <Figure kind={kind} shown={shown} toggle={() => setShown(shown === "text" ? "picture" : "text")}>
      {shown === "text" ? text : <PeleDiagram source={source} fallback={text} drawn={drawn} onDrawn={setDrawn} />}
    </Figure>
  );
}

// A structure a Report wrote before graphs existed: boxes in columns, with nothing said about what connects to what. It
// keeps rendering, so an old Report is read as it was written; a new Report is refused by the core and told to send a
// Pele source, which is why this path is read-only.
function ColumnsStructure({ picture }: { readonly picture: Extract<Picture, { readonly type: "structure"; readonly columns: readonly (readonly string[])[] }> }) {
  const [shown, setShown] = useState<"text" | "picture">("picture");
  return (
    <Figure kind="structure" shown={shown} toggle={() => setShown(shown === "text" ? "picture" : "text")}>
      {shown === "text" ? (
        <pre className="picture-lines">{picture.columns.map((column, index) => `${index + 1}. ${column.join(" · ")}`).join("\n")}</pre>
      ) : (
        <div className="structure-columns">
          {picture.columns.map((column, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
            <div className="structure-column" key={index}>
              {column.map((cell, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a box is positional in its column.
                <div className="structure-box" key={at}>
                  {cell}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </Figure>
  );
}

function TablePicture({ picture }: { readonly picture: Extract<Picture, { readonly type: "table" }> }) {
  return (
    <Figure kind="table">
      <TableWrap>
        <table>
          <thead>
            <tr>
              {picture.columns.map((column, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
                <th key={index} scope="col">{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {picture.rows.map((row, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a row is positional in the source.
              <tr key={at}>
                {row.map((cell, index) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
                  <td key={index}>
                    <span className="table-cell-label">{picture.columns[index]}</span>
                    <div className="table-cell-value prose"><InlineMarkdown text={cell} /></div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </Figure>
  );
}

const CHART_WIDTH = 640;
const CHART_HEIGHT = 300;
const CHART_PAD = { top: 16, right: 16, bottom: 56, left: 56 } as const;
const CHART_PALETTE = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--chart-6)"] as const;

function niceTicks(min: number, max: number, count = 4): number[] {
  if (!(max > min)) return [min, min + 1];
  return Array.from({ length: count + 1 }, (_, index) => min + ((max - min) * index) / count);
}

const numberText = (value: number): string => {
  if (Math.abs(value) >= 1000) return value.toLocaleString("ko-KR");
  if (Number.isInteger(value)) return String(value);
  return value.toFixed(Math.abs(value) < 1 ? 2 : 1);
};

// A data cell keeps the number as reported. `numberText` is for an axis label: it shortens 1.234 to 1.2 and 0.004 to 0.00.
const dataText = (value: number): string => (Object.is(value, -0) ? "0" : String(value));

function ChartPicture({ picture }: { readonly picture: Extract<Picture, { readonly type: "chart" }> }) {
  const [shown, setShown] = useState<"text" | "picture">("picture");
  const padLeft = picture.yLabel === undefined ? CHART_PAD.left : 96;
  // A chart is as wide as its labels need, within a readable range: two categories do not make a 640 px scroll box.
  const chartWidth = picture.variant === "scatter" ? CHART_WIDTH : Math.min(CHART_WIDTH, Math.max(DIAGRAM_MIN_WIDTH, picture.categories.length * 96 + padLeft + CHART_PAD.right));
  const plotWidth = chartWidth - padLeft - CHART_PAD.right;
  const plotHeight = CHART_HEIGHT - CHART_PAD.top - CHART_PAD.bottom;
  const scatter = picture.variant === "scatter";
  const yValues = scatter ? picture.series.flatMap((series) => series.points.map((point) => point.y)) : picture.series.flatMap((series) => series.values);
  const xValues = scatter ? picture.series.flatMap((series) => series.points.map((point) => point.x)) : [];
  const yMin = Math.min(0, ...yValues);
  const yMax = Math.max(0, ...yValues);
  const yTop = yMax === yMin ? yMax + 1 : yMax;
  const xMin = scatter ? Math.min(...xValues) : 0;
  const xMax = scatter ? Math.max(...xValues) : Math.max(1, picture.categories.length - 1);
  const yFor = (value: number): number => CHART_PAD.top + plotHeight - ((value - yMin) / (yTop - yMin)) * plotHeight;
  const xFor = (value: number): number => padLeft + (xMax === xMin ? plotWidth / 2 : ((value - xMin) / (xMax - xMin)) * plotWidth);
  const categoryX = (index: number): number => (scatter ? xFor(xValues[index] ?? 0) : padLeft + ((index + 0.5) / Math.max(1, picture.categories.length)) * plotWidth);
  const categoryStep = scatter ? 1 : Math.max(1, Math.ceil(picture.categories.length / 12));
  const xTicks = scatter ? niceTicks(xMin, xMax, 4) : picture.categories.flatMap((_, index) => (index % categoryStep === 0 ? [index] : []));

  return (
    <Figure kind="chart" shown={shown} label={shown === "text" ? "차트로 보기" : "표로 보기"} toggle={() => setShown(shown === "text" ? "picture" : "text")}>
      {picture.title === undefined ? null : <div className="chart-title">{picture.title}</div>}
      {shown === "text" ? (
        <ChartTable picture={picture} />
      ) : (
        <>
          <div className="chart-legend">
            {picture.series.map((series, index) => (
              <span className="chart-key" key={series.name}>
                <span className="chart-swatch" style={{ background: CHART_PALETTE[index % CHART_PALETTE.length] }} />
                {series.name}
              </span>
            ))}
          </div>
          <DiagramZoom label={picture.yLabel === undefined ? "차트" : `${picture.yLabel} 차트`}>
            <svg role="img" aria-label={picture.yLabel === undefined ? "차트" : `${picture.yLabel} 차트`} className="picture-svg" width={chartWidth} height={CHART_HEIGHT} viewBox={`0 0 ${chartWidth} ${CHART_HEIGHT}`}>
              {niceTicks(yMin, yTop).map((tick) => (
                <g key={tick}>
                  <line x1={padLeft} y1={yFor(tick)} x2={chartWidth - CHART_PAD.right} y2={yFor(tick)} stroke="var(--hair)" />
                  <text x={padLeft - 8} y={yFor(tick) + 4} textAnchor="end" fontSize="12" fill="var(--mute)">
                    {numberText(tick)}
                    {picture.yUnit === undefined ? "" : ` ${picture.yUnit}`}
                  </text>
                </g>
              ))}
              {xTicks.map((tick) => {
                const at = scatter ? xFor(tick) : categoryX(tick);
                return (
                  <text key={tick} x={at} y={CHART_HEIGHT - CHART_PAD.bottom + 20} textAnchor="middle" fontSize="12" fill="var(--mute)">
                    {scatter ? numberText(tick) : clip(picture.categories[tick] ?? "", 14)}
                  </text>
                );
              })}
              {picture.variant === "bar"
                ? picture.series.map((series, seriesIndex) => {
                    const band = plotWidth / Math.max(1, picture.categories.length);
                    const bar = (band * 0.8) / picture.series.length;
                    return series.values.map((value, index) => (
                      <rect
                        // biome-ignore lint/suspicious/noArrayIndexKey: a bar is positional in its category.
                        key={`${seriesIndex}:${index}`}
                        x={padLeft + index * band + band * 0.1 + seriesIndex * bar}
                        y={Math.min(yFor(value), yFor(0))}
                        width={Math.max(1, bar - 2)}
                        height={Math.max(1, Math.abs(yFor(value) - yFor(0)))}
                        fill={CHART_PALETTE[seriesIndex % CHART_PALETTE.length]}
                      />
                    ));
                  })
                : null}
              {picture.variant === "line"
                ? picture.series.map((series, seriesIndex) => (
                    <g key={series.name}>
                      <polyline
                        fill="none"
                        stroke={CHART_PALETTE[seriesIndex % CHART_PALETTE.length]}
                        strokeWidth="2"
                        points={series.values.map((value, index) => `${categoryX(index)},${yFor(value)}`).join(" ")}
                      />
                      {series.values.map((value, index) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a point is positional in its series.
                        <circle key={index} cx={categoryX(index)} cy={yFor(value)} r="3" fill={CHART_PALETTE[seriesIndex % CHART_PALETTE.length]} />
                      ))}
                    </g>
                  ))
                : null}
              {picture.variant === "scatter"
                ? picture.series.map((series, seriesIndex) =>
                    series.points.map((point, index) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: a point is positional in its series.
                      <circle key={`${seriesIndex}:${index}`} cx={xFor(point.x)} cy={yFor(point.y)} r="4" fill={CHART_PALETTE[seriesIndex % CHART_PALETTE.length]} />
                    )),
                  )
                : null}
              {picture.xLabel === undefined ? null : (
                <text x={padLeft + plotWidth / 2} y={CHART_HEIGHT - 10} textAnchor="middle" fontSize="12" fill="var(--mute)">
                  {picture.xLabel}
                  {picture.xUnit === undefined ? "" : ` (${picture.xUnit})`}
                </text>
              )}
              {picture.yLabel === undefined ? null : (
                <text x={14} y={CHART_PAD.top + plotHeight / 2} textAnchor="middle" fontSize="12" fill="var(--mute)" transform={`rotate(-90 14 ${CHART_PAD.top + plotHeight / 2})`}>
                  {picture.yLabel}
                  {picture.yUnit === undefined ? "" : ` (${picture.yUnit})`}
                </text>
              )}
            </svg>
          </DiagramZoom>
        </>
      )}
    </Figure>
  );
}

function ChartTable({ picture }: { readonly picture: Extract<Picture, { readonly type: "chart" }> }) {
  const head = picture.variant === "scatter" ? ["x", "series", "y"] : [picture.xLabel ?? "항목", ...picture.series.map((series) => series.name)];
  const rows =
    picture.variant === "scatter"
      ? picture.series.flatMap((series) => series.points.map((point) => [dataText(point.x), series.name, dataText(point.y)]))
      : picture.categories.map((category, index) => [category, ...picture.series.map((series) => dataText(series.values[index] ?? 0))]);
  return (
    <TableWrap>
      <table>
        <thead>
          <tr>
            {head.map((cell, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
              <th key={index}>{cell}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a row is positional in the source.
            <tr key={at}>
              {row.map((cell, index) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a column is its index, and the columns never reorder.
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableWrap>
  );
}

// The html a file picture shows runs no script: the frame has an empty sandbox, and this policy keeps it from loading
// anything either. Both are the viewer's promise (#180/#226), not the file's.
const FILE_POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">`;

/**
 * A document carrying the policy that confines it. The policy goes right after the doctype and before every other byte: a
 * `<meta>` policy covers only the markup that follows it, and looking for the document's own `<head>` to insert it into is
 * fooled by a `<header>` or a comment that spells `<head>`, which leaves the policy where a browser ignores it and the
 * document free to load what it likes (#421). The doctype stays first, so the document keeps its standards mode, and the
 * parser reads a leading `<meta>` into the head it makes for it, which is what makes the policy apply at all.
 */
export function withPolicy(html: string): string {
  const at = insertionPoint(html);
  return html.slice(0, at) + FILE_POLICY + html.slice(at);
}

const WHITESPACE = /[\t\n\f\r ]/;

/**
 * Where the policy goes: right after the doctype, before every other byte. Whitespace and a comment may legally come
 * before a doctype and neither is content, so they stay in front of the policy; a document whose doctype cannot be placed
 * this way keeps the policy as its first byte instead, which costs its standards mode but never its confinement.
 */
function insertionPoint(html: string): number {
  // Only ASCII whitespace is skipped, because that is all the parser skips: any other space-like character is content, and
  // a doctype after it is ignored, which would leave the policy in the body where its policy counts for nothing. A leading
  // byte order mark is stripped as the stream is read, so it may stay in front of the policy too.
  let at = html.startsWith("\ufeff") ? 1 : 0;
  for (;;) {
    while (at < html.length && WHITESPACE.test(html[at] ?? "")) at += 1;
    if (!html.startsWith("<!--", at)) break;
    const end = commentEnd(html, at + 4);
    if (end === -1) return 0;
    at = end;
  }
  const doctype = /^<!doctype[^>]*>/i.exec(html.slice(at));
  return doctype === null ? 0 : at + doctype[0].length;
}

/**
 * The index after a comment's close, read as a browser reads one: `-->`, then `--!>`, and at once for `<!-->` and
 * `<!--->`. A comment read as longer than the parser read it would leave the policy behind content the parser had already
 * opened, so each of those ends the comment here too.
 */
function commentEnd(html: string, from: number): number {
  if (html.startsWith(">", from)) return from + 1;
  if (html.startsWith("->", from)) return from + 2;
  const dash = html.indexOf("-->", from);
  const bang = html.indexOf("--!>", from);
  if (dash === -1) return bang === -1 ? -1 : bang + 4;
  if (bang === -1 || dash < bang) return dash + 3;
  return bang + 4;
}

type FileState = { readonly state: "loading" } | { readonly state: "error"; readonly message: string } | { readonly state: "ready"; readonly file: TicketFile };

function FilePicture({ picture, ticketId, readFile }: { readonly picture: Extract<Picture, { readonly type: "file" }>; readonly ticketId: string | undefined; readonly readFile: ReadFile | undefined }) {
  const [read, setRead] = useState<FileState>({ state: "loading" });
  const [large, setLarge] = useState<Large>();
  const opener = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (ticketId === undefined || readFile === undefined) return;
    let live = true;
    setRead({ state: "loading" });
    readFile(ticketId, picture.path).then(
      (file) => {
        if (live) setRead({ state: "ready", file });
      },
      (error: unknown) => {
        if (live) setRead({ state: "error", message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [readFile, ticketId, picture.path]);

  // The button that opened the viewer takes focus back when it closes, so a keyboard returns where it was.
  function open(button: HTMLButtonElement, content: Large): void {
    opener.current = button;
    setLarge(content);
  }

  const loaded = read.state === "ready" ? read.file : undefined;
  // A document opens full window as the same confined page the card's frame draws, never as the file's own bytes: the
  // policy keeps its script from running wherever it is shown (#180/#226).
  const confined = loaded?.kind === "html" ? withPolicy(loaded.text ?? "") : undefined;

  const body = ((): ReactNode => {
    if (ticketId === undefined || readFile === undefined) return <p className="file-note">파일을 열 수 없습니다: 이 Report가 Ticket을 이름 짓지 않았습니다.</p>;
    if (read.state === "loading") return <p className="file-note">파일을 읽는 중…</p>;
    if (read.state === "error") return <p className="file-note file-missing">{read.message}</p>;
    const file = read.file;
    if (file.kind === "html") return <iframe className="file-frame" title={picture.path} sandbox="" srcDoc={confined ?? ""} />;
    if (file.kind === "image") {
      return (
        <button
          type="button"
          className="imagewrap"
          aria-label={`${picture.path} 크게 보기`}
          title="크게 보기"
          onClick={(event) => {
            const image = event.currentTarget.querySelector("img");
            const content = image === null ? undefined : imageLarge(image);
            if (content !== undefined) open(event.currentTarget, content);
          }}
        >
          <img className="file-image" src={`data:${file.mime};base64,${file.data ?? ""}`} alt={picture.path} />
          <span className="diagram-open">
            <Icon name="expand" size={14} />
          </span>
        </button>
      );
    }
    if (file.kind === "video") {
      return (
        // biome-ignore lint/a11y/useMediaCaption: File pictures supply no caption asset; an empty track would falsely claim captions.
        <video
          className="file-video"
          aria-label={picture.path}
          src={`data:${file.mime};base64,${file.data ?? ""}`}
          controls
          preload="metadata"
          playsInline
          onError={() => setRead({ state: "error", message: `동영상을 재생할 수 없습니다: ${picture.path}. 지원하지 않는 코덱이거나 손상된 파일입니다.` })}
        />
      );
    }
    if (file.kind === "markdown") return <DocumentCard path={picture.path} ticketId={ticketId} />;
    return <pre className="picture-lines">{file.text ?? ""}</pre>;
  })();

  return (
    <>
      <Figure kind="file" extra={`file-picture-${picture.kind}`}>
        <div className="file-head">
          <span className="file-kind">{picture.kind.toUpperCase()}</span>
          <code className="file-path">{picture.path}</code>
          {confined === undefined ? null : (
            <button
              type="button"
              className="file-open"
              aria-label={`${picture.path} 전체 창으로 보기`}
              title="전체 창으로 보기"
              onClick={(event) => open(event.currentTarget, { kind: "frame", title: picture.path, html: confined })}
            >
              <Icon name="expand" size={14} />
            </button>
          )}
        </div>
        {body}
      </Figure>
      {large === undefined ? null : <PictureViewer large={large} label={picture.path} returnTo={opener} onClose={() => setLarge(undefined)} />}
    </>
  );
}

function DocumentCard({ path, ticketId }: { readonly path: string; readonly ticketId: string | undefined }) {
  return (
    <div className="document-card">
      <Icon name="report" size={18} />
      <div><span className="file-kind">MARKDOWN</span><code className="file-path">{path}</code></div>
      {ticketId === undefined ? <span className="file-note">파일을 열 수 없습니다: Ticket이 없습니다.</span> : (
        <a className="document-open" href={formatRoute({ kind: "document", ticketId, path })}>문서 열기 <Icon name="expand" size={14} /></a>
      )}
    </div>
  );
}

/** The note a picture outside the nine draws: the card names its kind instead of rendering nothing. */
export function UnreadablePicture({ type }: { readonly type: string }) {
  return (
    <Figure kind="unknown">
      <p className="m-0 text-xs text-faint">{`표시할 수 없는 그림입니다 (${type}).`}</p>
    </Figure>
  );
}

/** The picture a Report carries, drawn by its kind; a type outside the nine is named rather than dropped. */
export function ReportPicture({ picture, ticketId, readFile }: { readonly picture: Picture; readonly ticketId?: string; readonly readFile?: ReadFile }) {
  // The stored type, before the union narrows: the marker and the default branch are where it can be outside the nine.
  const type: string = picture.type;
  // A refused stored picture lowers to this marker, whose kind may be a known type with an old representation: name it,
  // never choose that kind's renderer from a payload that cannot feed it.
  if (type === "unreadable") {
    const kind: unknown = "kind" in picture ? picture.kind : undefined;
    return <UnreadablePicture type={typeof kind === "string" ? kind : "unknown"} />;
  }
  switch (picture.type) {
    case "tree":
    case "diff":
    case "code":
      return <LinePicture picture={picture} />;
    case "sequence":
      return <SequencePicture picture={picture} />;
    case "structure":
      return "columns" in picture ? <ColumnsStructure picture={picture} /> : <SourceDiagram kind="structure" source={structureSource(picture)} description={structureText(picture)} />;
    case "table":
      return <TablePicture picture={picture} />;
    case "chart":
      return <ChartPicture picture={picture} />;
    case "pele":
    case "mermaid":
      return <SourceDiagram kind={picture.type} source={picture.source} />;
    case "file":
      if (picture.kind === "markdown") return <Figure kind="file" extra="file-picture-markdown"><DocumentCard path={picture.path} ticketId={ticketId} /></Figure>;
      return <FilePicture picture={picture} ticketId={ticketId} readFile={readFile} />;
    default:
      // Older or tampered storage can carry a type outside the nine the core validates: name it, never vanish.
      return <UnreadablePicture type={type} />;
  }
}
