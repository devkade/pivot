// Reports read relative paths from core.read's recorded Ticket working folder. Main reads absolute paths from the
// instance's injected ticket tree. Both boundaries share realpath containment, regular-file and byte-limit checks;
// the page receives text or base64 image bytes, never a browser file: URL.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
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

type TicketFileKind = "html" | "markdown" | "image" | "text";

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

  return readConfinedFile(view.workingDir, path);
}

// Main has no Ticket id. Only absolute paths within this instance's ticket tree are readable.
export function readMainFile(ticketRoot: string, path: string): TicketFile {
  if (!isAbsolute(path) || path.split(/[\\/]/).includes("..")) throw new RequestError("invalid_input", "Main files must be absolute paths inside the instance's ticket tree");
  const local = relative(ticketRoot, path);
  if (isAbsolute(local) || local.split(/[\\/]/).includes("..")) throw new RequestError("forbidden", "path may not leave the instance's ticket tree");
  return readConfinedFile(ticketRoot, local);
}

function readConfinedFile(folder: string, path: string): TicketFile {
  const root = (() => {
    try {
      return realpathSync(folder);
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
