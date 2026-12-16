// Assemble the accepted Report once for the Console and text-only channels.
import type { Report, ReportBlock, ReportPicture } from "@pivot/extension-api";
import { completionBlocks, type ReportHistory } from "./completion.ts";
import { renderInterviewCard } from "./interview-surface.ts";
import { viewReader } from "./surface-schema.ts";
import type { TicketInput } from "./ticket-types.ts";
import { reportKorean, statusEmphasisPrefix } from "./report-emphasis.ts";

function pictureText(picture: ReportPicture): string {
  switch (picture.type) {
    case "file": return `${picture.kind} · ${picture.path}`;
    case "pele": return picture.source;
    case "sequence": return picture.messages.map(m => `${m.from} → ${m.to} · ${m.label}`).join("\n");
    case "chart": {
      const labels = [picture.title, picture.xLabel, picture.yLabel].filter(Boolean).join(" · ");
      const x = picture.xUnit ?? "", y = picture.yUnit ?? "";
      const rows = picture.variant === "scatter"
        ? picture.series.map(s => `${s.name} · ${s.points.map(p => `(${p.x}${x}, ${p.y}${y})`).join(", ")}`)
        : picture.series.map(s => `${s.name} · ${s.values.map((n, i) => `${picture.categories[i]}${x} → ${n}${y}`).join(", ")}`);
      return [labels, ...rows].filter(Boolean).join("\n");
    }
    default: return picture.lines.join("\n");
  }
}

function blockText(block: ReportBlock): string {
  switch (block.kind) {
    case "markdown": return block.text;
    case "changed": return [...block.lines, ...block.files].join("\n");
    case "commands": return block.items.map(i => [i.command, ...i.output].join("\n")).join("\n");
    case "next": return [block.question, ...block.options.map(o => `${o.label}${o.recommended ? " ★" : ""} · ${o.result}`)].join("\n");
    case "picture": return pictureText(block.picture);
  }
}

const line = (s: string) => s.replace(/\s+/g, " ").trim();
const excerpt = (s: string) => s.length > 360 ? `${s.slice(0, 359)}…` : s;

/** Only keep past leads and the latest explicit work facts. Never copy a generated timeline into the next one. */
export function remember(history: ReportHistory, input: Report, seq: number): ReportHistory {
  const work = input.work ?? history.work;
  return { recent: [...(history.recent ?? []), `#${seq} · ${excerpt(line(input.text))}`].slice(-6), ...(work ? { work } : {}) };
}

/** Merge Core facts with the writer's fields, preserving the order of additional blocks. */
export function present(input: Report, ticket: TicketInput, history: ReportHistory, body: readonly ReportBlock[] | undefined, structured: boolean): readonly ReportBlock[] | undefined {
  if (input.parts || input.picture || (!input.completion && !input.context && !structured)) return body;
  const ko = reportKorean(ticket.reportLanguage, input.text);
  const blocks: ReportBlock[] = [];
  const add = (text: string) => blocks.push({ kind: "markdown", text });
  const context = input.context;
  if (context) {
    const work = input.work ?? history.work;
    const unknown = ko ? "미확인" : "unknown";
    // A brief may also contain private execution instructions. The public title anchors the writer's goal.
    const goal = excerpt(line(ticket.title ?? "")) || context.goal;
    add([
      `**${ko ? "목표" : "Goal"}** · ${goal}`,
      ...(goal === context.goal ? [] : [context.goal]),
      ...(history.recent ?? []),
    ].join("\n\n"));
    add([
      `**${ko ? "현재" : "Now"}** · ${context.progress}`,
      `${ko ? "기록 기준" : "Last reported"} · ${work?.branch ?? ticket.workspace?.branch ?? unknown} · PR ${work?.pullRequest ?? unknown} · CI ${work?.ci ?? unknown} · ${ko ? "병합" : "Merge"} ${work?.merge ?? unknown}`,
    ].join("\n\n"));
    add(`**${ko ? "결정이 필요한 이유" : "Issue"}** · ${context.issue}\n\n**${ko ? "관찰" : "Evidence"}** · ${context.evidence}\n\n**${ko ? "권고" : "Recommendation"}** · ${context.recommendation}`);
  } else if (!input.completion) {
    const label = ko ? ({ progress: "진행", idle: "대기", blocked: "차단", failed: "실패", dropped: "중단", ready: "완료" } as const)[input.state] : input.state;
    add(`${history.recent?.at(-1) ?? (ko ? "시작" : "Start")} → **${label}**`);
    if (input.evidence) add(`**${ko ? "관찰" : "Evidence"}** · ${input.evidence}`);
  }
  if (input.work && !context) add(`${input.work.branch} · PR ${input.work.pullRequest} · CI ${input.work.ci} · ${input.work.merge}`);
  if (input.completion) {
    const primary = body?.[0]?.kind === "picture";
    if (primary && body[0]) blocks.push(body[0]);
    blocks.push(...completionBlocks(input.completion, ko), ...(body?.slice(primary ? 1 : 0) ?? []));
  } else blocks.push(...(body ?? []));
  // The authored body was checked against its 24-block, 64 KiB input budget before it arrived, and the context and
  // completion blocks are Core's own. The assembled list is bounded by the stored surface limits the caller applies, not
  // by the input budget, so a full body is not refused for the blocks Core added.
  return blocks;
}

/** A question the relay names: one this Report opened, or an open one it escalated, as the Ticket holds it. */
export type RelayQuestion = {
  readonly text: string;
  readonly options?: readonly {
    readonly key?: string;
    readonly label: string;
    readonly result: string;
    readonly recommended?: boolean;
    readonly pros?: string;
    readonly cons?: string;
  }[];
};

// A lead that opens a block keeps the block at the start of its own line: the status marker leads the line above it.
const BLOCK_LEAD = /^(?: {4}| {0,3}(?:```|~~~|#{1,6}\s|[-*+]\s|\d+[.)]\s|>\s?|\|))/u;

/** The status marker and lead, keeping a leading block construct at the start of its own line beneath the marker. */
function statusLead(state: string, text: string, language: "ko" | "en"): string {
  const prefix = statusEmphasisPrefix(state, text, language);
  if (prefix === "") return text;
  return BLOCK_LEAD.test(text) ? `${prefix.trimEnd()}\n${text}` : `${prefix}${text}`;
}

/**
 * The same ordered fields as Console. A question's answer widgets become numbered alternatives in chat. The questions
 * are the ones the Ticket holds after this Report (opened and escalated, once each by id), not the Report's own copy: a
 * blocked Report that repeats an open question by its text still offers the choices the Ticket has for it.
 */
export function reportText(input: Report, blocks: readonly ReportBlock[] | undefined, proof: string | null, ko: boolean, questions: readonly RelayQuestion[], cardText?: string): string {
  // The Report's state leads its text in this same system; the marker falls back to nothing when emphasis is off.
  const lead = statusLead(input.state, input.text, ko ? "ko" : "en");
  const lines = [lead, ...(blocks ?? []).map(blockText)];
  if (proof && !lines.some(text => text.endsWith(` · ${proof}`))) lines.push(proof);
  if (cardText !== undefined) lines.push(cardText);
  else if (questions.length > 0) {
    lines.push(renderInterviewCard(questions.map((question) => ({
      text: question.text,
      kind: question.options === undefined ? "text" : "choice",
      ...(question.options === undefined ? {} : { options: question.options.map((option) => ({
        label: option.label,
        result: option.result,
        ...(option.key === undefined ? {} : { key: option.key }),
        ...(option.recommended === undefined ? {} : { recommended: option.recommended }),
        ...(option.pros === undefined ? {} : { pros: option.pros }),
        ...(option.cons === undefined ? {} : { cons: option.cons }),
      })) }),
    })), { ...(input.interview?.title === undefined ? {} : { title: input.interview.title }), ko }).text);
  }
  return relayView(lines, blocks ?? []);
}

const readView = viewReader({ id: 100, text: 65_536, body: 65_536 });
const catalog = { id: "pivot.report.inline", terms: [{ key: "report", role: "group" }, { key: "line", role: "prose" }, { key: "literal", role: "code" }] };

/** Keep a trusted plain transcript even when the complete view exceeds the live contribution budget. */
function relayView(lines: string[], blocks: readonly ReportBlock[]): string {
  const original = lines.join("\n\n");
  const leaves = lines.map((text, index) => {
    const block = blocks[index - 1];
    const code = block?.kind === "commands" || (block?.kind === "picture" && ["code", "tree", "diff", "pele"].includes(block.picture.type));
    return { id: `part${index}`, term: code ? "literal" : "line", text };
  });
  const result = readView({
    version: "view/1", catalogId: catalog.id, root: "root", fallbackText: lines[0],
    nodes: [{ id: "root", term: "report", children: leaves.map(item => item.id) }, ...leaves],
  }, [catalog], original);
  if ("fallbackText" in result) return result.fallbackText;
  const nodes = new Map(result.view.nodes.map(node => [node.id, node]));
  const order = nodes.get(result.view.root)?.children ?? [];
  return order.map(id => {
    const node = nodes.get(id);
    const text = node?.text ?? "";
    return node?.term === "literal" && !text.includes("```") ? `\`\`\`text\n${text}\n\`\`\`` : text;
  }).join("\n\n");
}
