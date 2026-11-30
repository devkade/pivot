// One line that says what a tool call did, plus the pretty form of its arguments. `args` is the JSON the core rendered,
// which ends with "..." when it was cut, so every reader here tolerates text that does not parse.

const SUMMARY_MAX = 200;
// A card body over this many characters shows its first BODY_HEAD characters and says how long the whole is. The
// measured worst case on the dev instance is a 12,352-character tool result; one rule, no per-tool guessing.
const BODY_MAX = 4000;
const BODY_HEAD = 2000;

// Top-level scalar fields of JSON that does not parse. The core cuts long arguments mid-string, and a cut call still
// has the field a reader wants, so the last value may run to the end with no closing quote.
const SCALAR = /"([A-Za-z_]\w*)"\s*:\s*(?:"((?:[^"\\]|\\.)*)(?:"|$)|(-?\d+(?:\.\d+)?|true|false))/g;

function scan(raw) {
  const values = {};
  for (const match of raw.matchAll(SCALAR)) {
    values[match[1]] = match[2] === undefined ? JSON.parse(match[3]) : match[2].replace(/\\n/g, "\n").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  return Object.keys(values).length === 0 ? undefined : values;
}

/** `{ values, truncated, partial }`: values is the parsed object, or the fields a scan still reads out of cut JSON. */
export function parseArgs(args) {
  const raw = typeof args === "string" ? args : "";
  const truncated = raw.endsWith("...");
  if (raw === "") return { values: undefined, truncated, raw, partial: false };
  if (!truncated) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object") return { values: parsed, truncated: false, raw, partial: false };
    } catch {
      // not JSON after all: the scan below still finds its fields
    }
  }
  return { values: scan(raw), truncated, raw, partial: true };
}

/** The Arguments section: pretty JSON when the arguments parsed whole, the raw text when the core cut them. */
export function prettyArgs(args) {
  const { values, truncated, raw, partial } = parseArgs(args);
  return values === undefined || partial ? { text: raw, truncated, pretty: false } : { text: JSON.stringify(values, undefined, 2), truncated: false, pretty: true };
}

const HOME = /^\/(?:Users|home)\/[^/]+(?=\/|$)/;

export function shortPath(path) {
  return typeof path === "string" ? path.replace(HOME, "~") : "";
}

const firstLine = (value) => (typeof value === "string" ? value.split("\n").find((line) => line.trim() !== "") ?? "" : "");

function pairs(values) {
  return Object.entries(values)
    .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
    .join(" ");
}

const collapse = (text) => text.replace(/\s+/g, " ").trim();

const cut = (text) => (text.length > SUMMARY_MAX ? `${text.slice(0, SUMMARY_MAX - 1)}\u2026` : text);

const STATE_LABELS = {
  working: "진행 중", progress: "Progress", ready: "Ready", attention: "Attention", blocked: "Blocked",
  idle: "Idle", completed: "Completed", dropped: "Dropped", stopped: "Stopped", failed: "실패", faulted: "오류",
};

export const stateLabel = (state) => (Object.hasOwn(STATE_LABELS, state) ? STATE_LABELS[state] : state);

const SUMMARIES = {
  bash: (v) => `$ ${firstLine(v.command)}`,
  read: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  write: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  edit: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  create_ticket: (v) => (typeof v.title === "string" && v.title !== "" ? v.title : firstLine(v.brief)),
  deliver: (v) => `Ticket ${v.ticketId ?? ""}`.trim(),
  reply: (v) => firstLine(v.text),
  report: (v) => `${stateLabel(v.state) ?? "Report"}: ${firstLine(v.text)}`,
  progress: (v) => firstLine(v.step),
  stop_ticket: (v) => `Ticket ${v.ticketId ?? ""}`.trim(),
  retry_ticket: (v) => `Ticket ${v.ticketId ?? ""}`.trim(),
  read_ticket: (v) => `Ticket ${v.ticketId ?? ""}`.trim(),
  find_tickets: (v) => pairs(v),
  list_tickets: (v) => pairs(v),
};

/** The one line next to a tool's name in a collapsed card. Empty when the arguments say nothing readable. */
export function toolSummary(tool, args) {
  const { values } = parseArgs(args);
  if (values === undefined) return cut(collapse(typeof args === "string" ? args : ""));
  const summary = SUMMARIES[tool];
  return cut(collapse(summary ? summary(values) : pairs(values)));
}

/** `{ text, total, clipped }`: what a card body shows first, how long the whole is, and whether anything is held back.
 * A body at or under the threshold is returned whole and `clipped` is false, so nothing short ever grows a button. */
export function clipBody(text) {
  const whole = typeof text === "string" ? text : "";
  if (whole.length <= BODY_MAX) return { text: whole, total: whole.length, clipped: false };
  return { text: whole.slice(0, BODY_HEAD), total: whole.length, clipped: true };
}
