// The open view in the URL fragment (`#/main`, `#/all`, `#/ticket/<ticketId>`), so a reload, Back and Forward and a
// bookmark return to it. A fragment never reaches the server, which serves index.html only for `/`.

const MAIN = { kind: "main" };

/** The fragment that names `view`. The Ticket id is percent-encoded, so any id survives the round trip. */
export function formatViewHash(view) {
  return view.kind === "ticket" ? `#/ticket/${encodeURIComponent(view.id)}` : `#/${view.kind}`;
}

/**
 * The view a fragment names (`location.hash`, with or without its `#`). An empty or malformed fragment names Main.
 * Whether a named Ticket exists is the page's question: this reads the URL alone.
 */
export function parseViewHash(hash) {
  const parts = hash.replace(/^#/, "").split("/");
  if (parts[0] !== "") return MAIN;
  if (parts.length === 2 && (parts[1] === "main" || parts[1] === "all")) return { kind: parts[1] };
  if (parts.length !== 3 || parts[1] !== "ticket" || parts[2] === "") return MAIN;
  try {
    return { kind: "ticket", id: decodeURIComponent(parts[2]) };
  } catch {
    // Not valid percent-encoding (`%E0%A4%A`): no Ticket can be named that way.
    return MAIN;
  }
}

/** Longest view label the document title keeps before it cuts the label with an ellipsis. */
export const TITLE_LABEL_MAX = 40;

/** The document title: the view's label (cut to `TITLE_LABEL_MAX` characters), then the instance it is attached to. */
export function documentTitle(label, instance) {
  const chars = [...label];
  const short = chars.length > TITLE_LABEL_MAX ? `${chars.slice(0, TITLE_LABEL_MAX - 1).join("").trimEnd()}\u2026` : label;
  return `${short} \u00b7 ${instance ?? "Pivot"}`;
}
