import type { ReportSurface } from "@pivot/extension-api";
import type { ConversationEntry } from "./api.ts";
import { readInterviewSurface } from "./interview-surface.ts";
import { readReportPicture } from "./report-picture.ts";
import { readReportSurface, tryLowerReportSurface } from "./report-surface.ts";

// What an entry's Report data becomes for the page. Main's input text adds relay lines (status, title, threads) that are
// meant for Main, not for the person reading the Report, so the page reads only the entry's own fields.

/** A Report written before surfaces existed: lower its text, evidence and picture at read time. */
function legacySurface(data: { readonly ticketId: unknown; readonly seq: unknown; readonly at: unknown; readonly state: string; readonly text: string; readonly evidence: unknown; readonly picture: unknown }): ReportSurface | undefined {
  if (typeof data.ticketId !== "string" || data.ticketId === "") return undefined;
  try {
    return tryLowerReportSurface({
      ticketId: data.ticketId,
      seq: typeof data.seq === "number" ? data.seq : 0,
      state: data.state,
      text: data.text,
      evidence: typeof data.evidence === "string" && data.evidence !== "" ? data.evidence : null,
      parts: undefined,
      picture: readReportPicture(data.picture) ?? undefined,
      at: typeof data.at === "number" ? data.at : 0,
    });
  } catch {
    return undefined;
  }
}

/**
 * The Report a stored entry serves. A record with no surface is a Report from before surfaces existed and is lowered
 * here, so the page has one way to draw it. A record whose stored surface no longer reads is not regenerated: it is
 * marked unreadable, and the page drops the structured parts whole with its note.
 */
export function reportOf(data: unknown): Pick<ConversationEntry, "report"> {
  const { state, text, evidence, ticketId, picture, surface, interview, seq, at } = (data ?? {}) as {
    state?: unknown;
    text?: unknown;
    evidence?: unknown;
    ticketId?: unknown;
    picture?: unknown;
    surface?: unknown;
    interview?: unknown;
    seq?: unknown;
    at?: unknown;
  };
  if (typeof state !== "string" || typeof text !== "string") return {};
  const drawn = readReportPicture(picture);
  const asked = readInterviewSurface(interview);
  const hasSurface = surface !== undefined;
  const stored = hasSurface ? readReportSurface(surface) : undefined;
  const lowered = hasSurface ? undefined : legacySurface({ ticketId, seq, at, state, text, evidence, picture });
  return {
    report: {
      state,
      text,
      ...(typeof evidence === "string" && evidence !== "" ? { evidence } : {}),
      ...(typeof ticketId === "string" && ticketId !== "" ? { ticketId } : {}),
      ...(drawn === undefined ? {} : { picture: drawn }),
      ...(typeof seq === "number" && Number.isFinite(seq) ? { seq } : {}),
      // The accept time, not the entry's own timestamp: Main's queue may place the entry later while it is busy.
      ...(typeof at === "number" && Number.isFinite(at) && at > 0 ? { receivedAt: at } : {}),
      ...(stored === undefined && lowered === undefined ? {} : { surface: stored ?? lowered }),
      ...(hasSurface && stored === undefined ? { surfaceUnreadable: true } : {}),
      ...(asked === undefined ? {} : { interview: asked }),
    },
  };
}
