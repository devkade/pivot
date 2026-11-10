// One line that says what a tool call did, plus the pretty form of its arguments. `args` is the JSON the core rendered,
// which ends with "..." when it was cut, so every reader here tolerates text that does not parse.

const SUMMARY_MAX = 200;

/** `{ values, truncated }`: values is the parsed object, or undefined when the JSON was cut or malformed. */
export function parseArgs(args) {
  const raw = typeof args === "string" ? args : "";
  const truncated = raw.endsWith("...");
  if (raw === "" || truncated) return { values: undefined, truncated, raw };
  try {
    const parsed = JSON.parse(raw);
    return { values: parsed !== null && typeof parsed === "object" ? parsed : undefined, truncated: false, raw };
  } catch {
    return { values: undefined, truncated: false, raw };
  }
}

export function prettyArgs(args) {
  const { values, truncated, raw } = parseArgs(args);
  return values === undefined ? { text: raw, truncated, pretty: false } : { text: JSON.stringify(values, undefined, 2), truncated: false, pretty: true };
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

const SUMMARIES = {
  bash: (v) => `$ ${firstLine(v.command)}`,
  read: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  write: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  edit: (v) => shortPath(v.path ?? v.file_path ?? v.filePath),
  create_ticket: (v) => (typeof v.title === "string" && v.title !== "" ? v.title : firstLine(v.brief)),
  deliver: (v) => `ticket ${v.ticketId ?? ""}`.trim(),
  reply: (v) => firstLine(v.text),
  report: (v) => `${v.state ?? "report"}: ${firstLine(v.text)}`,
  progress: (v) => firstLine(v.step),
  stop_ticket: (v) => `ticket ${v.ticketId ?? ""}`.trim(),
  retry_ticket: (v) => `ticket ${v.ticketId ?? ""}`.trim(),
  read_ticket: (v) => `ticket ${v.ticketId ?? ""}`.trim(),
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
