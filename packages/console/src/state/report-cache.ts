// One Console document owns these maps. An access change retires the entire cache, including its SSE receiver.
import { validateReportFile, type ReadReportFile } from "./report-files.ts";
import type { Entry, ReportEntry, TicketFile } from "./types.ts";

interface Limits {
  count: number;
  bytes: number;
}

interface Readers {
  report(ticketId: string, seq: number, signal: AbortSignal): Promise<Entry>;
  file: ReadReportFile;
}

interface RequestSlot<T> {
  users: number;
  controller: AbortController;
  result: PromiseWithResolvers<T>;
}

function memory<T>(limits: Limits, revoke: () => void, sizeOf: (value: T) => number) {
  const copies = new Map<string, { value: T; bytes: number; current: boolean }>();
  const active = new Map<string, RequestSlot<T>>();
  let bytes = 0;

  function remove(key: string) {
    bytes -= copies.get(key)?.bytes ?? 0;
    copies.delete(key);
  }

  function trim() {
    for (const [key, copy] of copies) {
      if (copies.size <= limits.count && bytes <= limits.bytes) break;
      if (!copy.current || !active.has(key)) remove(key);
    }
  }

  function put(key: string, value: T) {
    remove(key);
    const size = sizeOf(value);
    copies.set(key, { value, bytes: size, current: true });
    bytes += size;
    trim();
    active.get(key)?.result.resolve(value);
  }

  function peek(key: string) {
    const copy = copies.get(key);
    return copy?.current ? copy.value : undefined;
  }

  function cancel(key: string, slot: RequestSlot<T>) {
    active.delete(key);
    slot.result.reject(new DOMException("Access ended", "AbortError"));
    slot.controller.abort();
  }

  async function load(key: string, slot: RequestSlot<T>, read: (signal: AbortSignal) => Promise<T>) {
    try {
      const value = await read(slot.controller.signal);
      if (!slot.controller.signal.aborted) put(key, value);
    } catch (error) {
      if (slot.controller.signal.aborted) return;
      active.delete(key);
      remove(key);
      slot.result.reject(error);
      if (error instanceof Error && "status" in error && (error.status === 401 || error.status === 403)) revoke();
    }
  }

  function acquire(key: string, read: (signal: AbortSignal, retained: () => T | undefined) => Promise<T>) {
    const existing = active.get(key);
    const slot = existing ?? { users: 0, controller: new AbortController(), result: Promise.withResolvers<T>() };
    if (!existing) {
      active.set(key, slot);
      const copy = copies.get(key);
      if (copy?.current) {
        copies.delete(key);
        copies.set(key, copy);
        slot.result.resolve(copy.value);
      } else void load(key, slot, (signal) => read(signal, () => copies.get(key)?.value));
    }
    slot.users++;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      if (--slot.users || active.get(key) !== slot) return;
      if (copies.get(key)?.current) {
        active.delete(key);
        trim();
        return;
      }
      setTimeout(() => {
        if (slot.users || active.get(key) !== slot) return;
        cancel(key, slot);
        // The response may have arrived while the last reader was leaving.
        trim();
      }, 0);
    }
    return { promise: slot.result.promise, release };
  }

  function reset(keepCopies: boolean) {
    if (keepCopies) {
      for (const copy of copies.values()) copy.current = false;
      trim();
    } else {
      copies.clear();
      bytes = 0;
    }
    for (const [key, slot] of active) cancel(key, slot);
  }

  function receive(key: string, value: T) {
    put(key, value);
    active.get(key)?.controller.abort();
  }
  return { peek, acquire, receive, reset };
}

function isReport(entry: Entry): entry is ReportEntry {
  const report = entry.report;
  return entry.kind === "report" && !!report?.ticketId && report.seq !== undefined && Number.isSafeInteger(report.seq) && report.seq > 0;
}

/** Create once per instance and authorization epoch. Dispose on logout and start a file access on each tab activation. */
export function createReportCache(read: Readers, limits?: { reports?: Limits; files?: Limits }) {
  const reports = memory<ReportEntry>(limits?.reports ?? { count: 100, bytes: 8 * 1024 * 1024 }, dispose, (entry) => 2 * JSON.stringify(entry).length);
  // Count UTF-16 bytes without copying a potentially multi-megabyte base64 string.
  const files = memory<TicketFile>(limits?.files ?? { count: 32, bytes: 16 * 1024 * 1024 }, dispose, (file) =>
    2 * (file.path.length + file.mime.length + file.kind.length + (file.revision?.length ?? 0) + (file.text?.length ?? 0) + (file.data?.length ?? 0)),
  );
  let disposed = false;
  let generation = 0;

  function dispose() {
    disposed = true;
    reports.reset(false);
    files.reset(false);
  }

  function receive(entry: Entry) {
    if (disposed || !isReport(entry)) return;
    const { ticketId, seq } = entry.report;
    const key = JSON.stringify([ticketId, seq]);
    if (!reports.peek(key)) reports.receive(key, entry);
  }

  function acquire(ticketId: string, seq: number) {
    if (disposed) throw new DOMException("Access ended", "AbortError");
    return reports.acquire(JSON.stringify([ticketId, seq]), async (signal) => {
      const entry = await read.report(ticketId, seq, signal);
      if (!isReport(entry) || entry.report.ticketId !== ticketId || entry.report.seq !== seq) throw new Error("Unexpected Report response");
      return entry;
    });
  }

  function beginFileAccess() {
    const current = ++generation;
    files.reset(true);
    return {
      peek(ticketId: string, path: string) {
        if (current === generation) return files.peek(JSON.stringify([ticketId, path]));
      },
      acquire(ticketId: string, path: string) {
        if (disposed || current !== generation) throw new DOMException("Access ended", "AbortError");
        return files.acquire(JSON.stringify([ticketId, path]), (signal, retained) => validateReportFile(read.file, ticketId, path, signal, retained));
      },
    };
  }
  return { receive, peek: (ticketId: string, seq: number) => reports.peek(JSON.stringify([ticketId, seq])), acquire, beginFileAccess, dispose };
}
