// Reports read relative paths inside the Ticket's own directory (its recorded working folder and worktree when they
// lie inside it). Main reads absolute paths from the instance's injected ticket tree. Both boundaries share realpath
// containment, regular-file and byte-limit checks; the page receives text or base64 image/video bytes, never a browser
// file: URL.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { resolveTicketFile, type ConsoleCore, type TicketFileRoots } from "@pivot/core";
import { RequestError } from "./request-fields.ts";

const TEXT_MAX_BYTES = 512 * 1024;
const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
const VIDEO_MAX_BYTES = 4 * 1024 * 1024;
const VIDEO_EXTENSIONS = new Set([".mp4", ".webm"]);
const UNSUPPORTED_VIDEO = new Set([".mov", ".mkv", ".avi", ".m4v"]);

const IMAGE_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
};

type TicketFileKind = "html" | "markdown" | "image" | "video" | "text";

export interface TicketFile {
  readonly path: string;
  readonly kind: TicketFileKind;
  readonly mime: string;
  readonly text?: string;
  readonly data?: string;
}

// Extensions select the reader; video bytes must also match their declared container.
function kindOf(path: string): TicketFileKind {
  const extension = path.slice(path.lastIndexOf(".")).toLowerCase();
  if (extension === ".html" || extension === ".htm") return "html";
  if (extension === ".md" || extension === ".markdown") return "markdown";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (UNSUPPORTED_VIDEO.has(extension)) throw new RequestError("invalid_input", `unsupported video format ${extension}; use .mp4 or .webm`);
  return Object.hasOwn(IMAGE_MIME, extension) ? "image" : "text";
}

const MP4_BRANDS = new Set(["isom", "iso2", "iso3", "iso4", "iso5", "iso6", "iso7", "iso8", "iso9", "mp41", "mp42", "avc1", "M4V ", "dash"]);

function isMp4(bytes: Buffer): boolean {
  if (bytes.length < 16 || bytes.toString("latin1", 4, 8) !== "ftyp") return false;
  const end = bytes.readUInt32BE(0);
  if (end < 16 || end > bytes.length || end % 4 !== 0) return false;
  for (let offset = 8; offset < end; offset += 4) {
    if (offset !== 12 && MP4_BRANDS.has(bytes.toString("latin1", offset, offset + 4))) return true;
  }
  return false;
}

// EBML sizes omit the leading marker; every element is bounded by its parent header.
function ebmlSize(bytes: Buffer, offset: number, end: number): { value: number; next: number } | undefined {
  const first = bytes[offset];
  if (offset >= end || first === undefined || first === 0) return undefined;
  let width = 1;
  let marker = 0x80;
  while ((first & marker) === 0) { width++; marker >>= 1; }
  if (offset + width > end) return undefined;
  let value = first & (marker - 1);
  for (let index = 1; index < width; index++) value = value * 256 + bytes.readUInt8(offset + index);
  if (!Number.isSafeInteger(value)) return undefined;
  return { value, next: offset + width };
}

function isWebm(bytes: Buffer): boolean {
  if (bytes.length < 5 || bytes.readUInt32BE(0) !== 0x1a45dfa3) return false;
  const header = ebmlSize(bytes, 4, bytes.length);
  if (header === undefined) return false;
  const end = header.next + header.value;
  if (end > bytes.length) return false;
  let offset = header.next;
  let webm = false;
  while (offset < end) {
    const first = bytes.readUInt8(offset);
    if (first === 0) return false;
    let width = 1;
    let marker = 0x80;
    while ((first & marker) === 0) { width++; marker >>= 1; }
    if (width > 4 || offset + width > end) return false;
    const docType = width === 2 && bytes.readUInt16BE(offset) === 0x4282;
    const size = ebmlSize(bytes, offset + width, end);
    if (size === undefined || size.next + size.value > end) return false;
    if (docType) {
      if (webm || size.value !== 4 || bytes.toString("latin1", size.next, size.next + size.value) !== "webm") return false;
      webm = true;
    }
    offset = size.next + size.value;
  }
  return webm;
}

export async function readTicketFile(core: ConsoleCore, ticketId: string, path: string): Promise<TicketFile> {
  const view = await core.read({ kind: "ticket", ticketId });
  if (view === undefined) throw new RequestError("unknown_ticket", `no Ticket ${ticketId}`);
  if (view.ticketDir === undefined && view.workingDir === undefined) {
    throw new RequestError("unavailable", "this Ticket recorded no working folder to read files from");
  }
  const roots: TicketFileRoots = {
    ...(view.ticketDir === undefined ? {} : { ticketDir: view.ticketDir }),
    ...(view.workingDir === undefined ? {} : { workingDir: view.workingDir }),
    ...(view.worktreeDir === undefined ? {} : { worktreeDir: view.worktreeDir }),
  };
  const resolved = resolveTicketFile(roots, path);
  if (!resolved.ok) throw new RequestError(resolved.code, resolved.message);
  return readResolvedFile(path, resolved.file);
}

// Main has no Ticket id. Only absolute paths within this instance's ticket tree are readable.
export function readMainFile(ticketRoot: string, path: string): TicketFile {
  if (!isAbsolute(path) || path.split(/[\\/]/).includes("..")) throw new RequestError("invalid_input", "Main files must be absolute paths inside the instance's ticket tree");
  const local = relative(ticketRoot, path);
  if (isAbsolute(local) || local.split(/[\\/]/).includes("..")) throw new RequestError("forbidden", "path may not leave the instance's ticket tree");
  return readConfinedFile(ticketRoot, local);
}

function readResolvedFile(path: string, target: string): TicketFile {
  const stat = statSync(target);
  if (!stat.isFile()) throw new RequestError("invalid_input", `${path} is not a file`);

  const kind = kindOf(target);
  if (kind === "image") {
    if (stat.size > IMAGE_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${IMAGE_MAX_BYTES} bytes`);
    const mime = IMAGE_MIME[target.slice(target.lastIndexOf(".")).toLowerCase()] ?? "application/octet-stream";
    return { path, kind, mime, data: readFileSync(target).toString("base64") };
  }
  if (kind === "video") {
    if (stat.size > VIDEO_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${VIDEO_MAX_BYTES} bytes`);
    const bytes = readFileSync(target);
    if (bytes.length > VIDEO_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${VIDEO_MAX_BYTES} bytes`);
    const extension = target.slice(target.lastIndexOf(".")).toLowerCase();
    if (!(extension === ".mp4" ? isMp4(bytes) : isWebm(bytes))) throw new RequestError("invalid_input", `${path} does not match its ${extension} video container`);
    return { path, kind, mime: extension === ".mp4" ? "video/mp4" : "video/webm", data: bytes.toString("base64") };
  }
  if (stat.size > TEXT_MAX_BYTES) throw new RequestError("invalid_input", `${path} is larger than ${TEXT_MAX_BYTES} bytes`);
  return { path, kind, mime: kind === "html" ? "text/html; charset=utf-8" : "text/plain; charset=utf-8", text: readFileSync(target, "utf8") };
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

  return readResolvedFile(path, target);
}
