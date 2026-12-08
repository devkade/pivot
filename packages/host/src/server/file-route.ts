// One file a Report names, read from the Ticket's working folder. Everything here is a boundary: the path is relative
// and confined to the folder (a `..`, an absolute path, or a symlink that leads outside is refused), the size is bounded,
// and the page gets text or base64 image bytes, never a filesystem path. `core.read` is the only source of the folder.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import type { ConsoleCore } from "@pivot/core";
import { RequestError } from "./request-fields.ts";

const TEXT_MAX_BYTES = 512 * 1024;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;

const IMAGE_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

export type TicketFileKind = "html" | "markdown" | "image" | "text";

export interface TicketFile {
  readonly path: string;
  readonly kind: TicketFileKind;
  readonly mime: string;
  readonly text?: string;
  readonly data?: string;
}

// The kind is chosen from the path's extension alone; anything else is text.
function kindOf(path: string): TicketFileKind {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".html" || extension === ".htm") return "html";
  if (extension === ".md" || extension === ".markdown") return "markdown";
  return Object.hasOwn(IMAGE_MIME, extension) ? "image" : "text";
}

export async function readTicketFile(core: ConsoleCore, ticketId: string, path: string): Promise<TicketFile> {
  const view = await core.read({ kind: "ticket", ticketId });
  if (view === undefined) throw new RequestError("unknown_ticket", `no Ticket ${ticketId}`);
  if (view.workingDir === undefined) throw new RequestError("unavailable", "this Ticket recorded no working folder to read files from");
  if (isAbsolute(path) || /^[A-Za-z]:[\\/]/.test(path) || path.split(/[\\/]/).includes("..")) {
    throw new RequestError("invalid_input", "path must stay inside the Ticket's working folder");
  }

  const root = (() => {
    try {
      return realpathSync(view.workingDir);
    } catch {
      throw new RequestError("not_found", "the Ticket's working folder is gone");
    }
  })();
  const target = (() => {
    try {
      return realpathSync(join(root, path));
    } catch {
      throw new RequestError("not_found", `no file ${path} in this Ticket's working folder`);
    }
  })();
  if (target !== root && !target.startsWith(root + sep)) throw new RequestError("forbidden", "path may not leave the Ticket's working folder");

  const stat = statSync(target);
  if (!stat.isFile()) throw new RequestError("invalid_input", `${path} is not a file`);

  const kind = kindOf(target);
  if (kind === "image") {
    if (stat.size > IMAGE_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${IMAGE_MAX_BYTES} bytes`);
    const mime = IMAGE_MIME[target.slice(target.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";
    return { path, kind, mime, data: readFileSync(target).toString("base64") };
  }
  if (stat.size > TEXT_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${TEXT_MAX_BYTES} bytes`);
  return { path, kind, mime: kind === "html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8", text: readFileSync(target, "utf8") };
}
