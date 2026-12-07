// A Mermaid fence drawn by the renderer bundled with the page. Nothing is fetched from another host, and the source is
// what shows until (or unless) it renders: an open fence, an invalid diagram, or a page without a DOM keeps the text.
// `securityLevel: "strict"` sanitizes labels; HTML labels and click handlers are off. `suppressErrorRendering` keeps a
// parse failure from drawing Mermaid's "Syntax error" diagram into the temporary element it appends to the page body,
// which it then leaves behind outside the card.
import { useEffect, useId, useState, type ReactNode } from "react";
import mermaid from "mermaid";

// Diagrams keep a readable floor and scroll sideways on a phone instead of shrinking below legibility (#226); the floor
// is CSS (`.diagramwrap svg`), so both Mermaid's SVG and the page's own diagrams share it.

let configured = false;

function configure(): void {
  if (configured) return;
  configured = true;
  const dark = typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
    htmlLabels: false,
    theme: dark ? "dark" : "neutral",
    flowchart: { htmlLabels: false, useMaxWidth: false },
    sequence: { useMaxWidth: false },
    class: { htmlLabels: false, useMaxWidth: false },
    state: { useMaxWidth: false },
    er: { useMaxWidth: false },
    gantt: { useMaxWidth: false },
    pie: { useMaxWidth: false },
  });
}

/** The diagram's SVG once it renders, else `fallback` (the source as a code block). */
export function MermaidDiagram({ source, fallback }: { readonly source: string; readonly fallback: ReactNode }) {
  const id = `pivot-mermaid-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const [svg, setSvg] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    setSvg(undefined);
    setFailed(false);
    configure();
    void mermaid
      .render(id, source)
      .then(({ svg: drawn }) => {
        if (live) setSvg(drawn);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [id, source]);

  if (svg === undefined) {
    return failed ? (
      <div className="diagram-failed">
        {fallback}
        <span className="diagram-note">다이어그램을 그릴 수 없어 원문을 보여줍니다.</span>
      </div>
    ) : (
      fallback
    );
  }
  return (
    <div className="diagramwrap">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: mermaid's own SVG, rendered in strict security mode with HTML labels and click handlers off. */}
      <div className="diagram" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}
