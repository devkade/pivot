import type { InterviewInput } from "@pivot/extension-api";
import type { ReportSurface } from "@pivot/a2ui";
import type { ConversationEntry } from "./api.ts";
import { lowerInterviewSurface, readInterviewSurface } from "./interview-surface.ts";
import { questionContextFields } from "./question-context.ts";
import { readReportPicture } from "./report-picture.ts";
import { tryLowerReportSurface } from "./report-surface.ts";
import { inspectSurface, SURFACE_ID } from "./surface-schema.ts";
import { isRecord } from "./type-guards.ts";

// What an entry's Report data becomes for the page. Main's input text adds relay lines (status, title, threads) that are
// meant for Main, not for the person reading the Report, so the page reads only the entry's own fields.

// A refused surface's id, when its messages still name one: bounded by the id the core writes, and the only part of a
// refused surface that leaves the core. The payload itself is dropped.
function storedSurfaceId(value: unknown): string | undefined {
  const messages = isRecord(value) ? value.messages : undefined;
  if (!Array.isArray(messages)) return undefined;
  for (const message of messages) {
    const created = isRecord(message) ? message.createSurface : undefined;
    if (!isRecord(created)) continue;
    const surfaceId = created.surfaceId;
    return typeof surfaceId === "string" && SURFACE_ID.test(surfaceId) ? surfaceId : undefined;
  }
  return undefined;
}

const PICTURE_TYPE_MAX = 32;

/** The kind a stored picture claims, bounded, when the core cannot validate it: the page names the placeholder. */
function unreadablePictureType(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.type !== "string" || value.type === "") return undefined;
  return value.type.slice(0, PICTURE_TYPE_MAX);
}

/** A Report written before surfaces existed: lower its text, evidence and picture at read time. */
function legacySurface(data: { readonly ticketId: unknown; readonly seq: unknown; readonly text: string; readonly evidence: unknown; readonly picture: unknown; readonly pictureUnreadable: string | undefined }): ReportSurface | undefined {
  if (typeof data.ticketId !== "string" || data.ticketId === "") return undefined;
  try {
    return tryLowerReportSurface({
      ticketId: data.ticketId,
      seq: typeof data.seq === "number" ? data.seq : 0,
      text: data.text,
      evidence: typeof data.evidence === "string" && data.evidence !== "" ? data.evidence : null,
      parts: undefined,
      picture: readReportPicture(data.picture) ?? undefined,
      ...(data.pictureUnreadable === undefined ? {} : { pictureUnreadable: data.pictureUnreadable }),
    });
  } catch {
    return undefined;
  }
}

/** Materialize the accepted card even after the period ends. Older entries have a surface or just a plain prompt. */
function interviewOf(data: unknown): ReportSurface | undefined {
  if (!isRecord(data) || typeof data.ticketId !== "string" || typeof data.seq !== "number") return undefined;
  const { ticketId, seq } = data;
  try {
    if (isRecord(data.card) && Array.isArray(data.card.questions)) {
      const interview = data.card as unknown as InterviewInput & { questions: { id: string; blocking: boolean }[] };
      return lowerInterviewSurface({ ticketId, seq, interview, questions: interview.questions });
    }
    if (typeof data.opened !== "string") return undefined;
    const text = typeof data.question === "string" ? data.question : data.state === "blocked" && typeof data.text === "string" ? data.text : undefined;
    if (!text?.trim()) return undefined;
    const blocking = data.blocking === true || data.state === "blocked";
    return lowerInterviewSurface({
      ticketId, seq,
      interview: { questions: [{ text, kind: "text", input: "long", blocking }] },
      questions: [{ id: data.opened, blocking }],
    });
  } catch {
    // Keep the old text fallback for a legacy implicit question too large for the surface contract.
    return undefined;
  }
}

/**
 * The Report a stored entry serves. A record with no surface is a Report from before surfaces existed and is lowered
 * here, so the page has one way to draw it. A record whose stored surface no longer reads is not regenerated: it is
 * marked unreadable with its id and the reason, and the page drops the structured parts whole with its note.
 */
export function reportOf(data: unknown): Pick<ConversationEntry, "report"> {
  const { state, text, evidence, ticketId, picture, surface, interview, seq, at, heartbeat, note } = (data ?? {}) as {
    state?: unknown;
    text?: unknown;
    evidence?: unknown;
    ticketId?: unknown;
    picture?: unknown;
    surface?: unknown;
    interview?: unknown;
    seq?: unknown;
    at?: unknown;
    heartbeat?: unknown;
    note?: unknown;
  };
  if (typeof state !== "string" || typeof text !== "string") return {};
  const drawn = readReportPicture(picture);
  const pictureUnreadable = drawn === undefined ? unreadablePictureType(picture) : undefined;
  const asked = interview === undefined ? interviewOf(data) : readInterviewSurface(interview);
  const hasSurface = surface !== undefined;
  const inspected = hasSurface ? inspectSurface(surface, "report") : undefined;
  const stored = inspected !== undefined && "surface" in inspected ? inspected.surface : undefined;
  const refusedId = inspected !== undefined && "reason" in inspected ? storedSurfaceId(surface) : undefined;
  const refused = inspected !== undefined && "reason" in inspected ? { ...(refusedId === undefined ? {} : { surfaceId: refusedId }), reason: inspected.reason } : undefined;
  const lowered = hasSurface ? undefined : legacySurface({ ticketId, seq, text, evidence, picture, pictureUnreadable });
  return {
    report: {
      state,
      text,
      ...(heartbeat === true ? { heartbeat: true } : {}),
      // The news form of a progress Report. Served as the entry stored it, never inferred from a heartbeat's absence:
      // an older entry marked neither is ordinary progress.
      ...(note === true ? { note: true } : {}),
      ...(typeof evidence === "string" && evidence !== "" ? { evidence } : {}),
      ...(typeof ticketId === "string" && ticketId !== "" ? { ticketId } : {}),
      ...(drawn === undefined ? {} : { picture: drawn }),
      ...(pictureUnreadable === undefined ? {} : { pictureUnreadable }),
      ...(typeof seq === "number" && Number.isFinite(seq) ? { seq } : {}),
      // The accept time, not the entry's own timestamp: Main's queue may place the entry later while it is busy.
      ...(typeof at === "number" && Number.isFinite(at) && at > 0 ? { receivedAt: at } : {}),
      ...(stored === undefined && lowered === undefined ? {} : { surface: stored ?? lowered }),
      ...(refused === undefined ? {} : { surfaceUnreadable: refused }),
      ...questionContextFields(isRecord(data) ? data.context : undefined),
      ...(asked === undefined ? {} : { interview: asked }),
    },
  };
}
