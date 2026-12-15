// A Markdown attachment has its own route and tab. Its bytes are fetched only when that document is opened.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useStore } from "../lib/hooks.ts";
import type { TicketFile, View } from "../state/types.ts";
import { Markdown, MarkdownFiles, ticketFiles } from "./markdown.tsx";
import type { ReadFile } from "./picture.tsx";

type DocumentState = { readonly state: "loading" } | { readonly state: "error"; readonly message: string } | { readonly state: "ready"; readonly text: string };

export function MarkdownDocument({ view, readFile }: { readonly view: View & { kind: "document" }; readonly readFile: ReadFile }) {
  const [read, setRead] = useState<DocumentState>({ state: "loading" });
  useEffect(() => {
    let live = true;
    setRead({ state: "loading" });
    readFile(view.ticketId, view.path).then((file) => {
      if (!live) return;
      setRead(file.kind === "markdown" ? { state: "ready", text: file.text ?? "" } : { state: "error", message: "Markdown 문서가 아닙니다." });
    }, (error: unknown) => {
      if (live) setRead({ state: "error", message: error instanceof Error ? error.message : String(error) });
    });
    return () => { live = false; };
  }, [readFile, view.ticketId, view.path]);
  return (
    <div className="document-page flex min-h-0 flex-1 flex-col overflow-y-auto">
      <article className="report-doc th mx-auto w-full max-w-180 px-5 pt-5 pb-6 phone:px-4">
        <header className="document-head"><h2>{view.path.split("/").at(-1)}</h2><code>{view.path}</code></header>
        {read.state === "loading" ? <p role="status">문서를 읽는 중…</p> : read.state === "error" ? <p role="alert">{read.message}</p> : <div className="prose document-content"><Markdown text={read.text} cacheKey={`document:${view.ticketId}:${view.path}`} /></div>}
      </article>
    </div>
  );
}

export function DocumentPage({ view }: { readonly view: View & { kind: "document" } }) {
  const { actions, state } = useStore("access");
  const readFile = useCallback((ticketId: string, path: string) => actions.request<TicketFile>(`/api/tickets/${encodeURIComponent(ticketId)}/file?path=${encodeURIComponent(path)}`), [actions]);
  // A link inside the document is relative to its own folder, and paths are read from the Ticket's folder.
  const folder = view.path.includes("/") ? view.path.slice(0, view.path.lastIndexOf("/")) : "";
  const workRoot = state.access?.workRoot;
  const files = useMemo(() => ticketFiles((path) => readFile(view.ticketId, path), { ticketId: view.ticketId, workRoot, base: folder }), [readFile, view.ticketId, workRoot, folder]);
  return (
    <MarkdownFiles.Provider value={files}>
      <MarkdownDocument view={view} readFile={readFile} />
    </MarkdownFiles.Provider>
  );
}
