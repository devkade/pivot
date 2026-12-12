import { useEffect, useId, useState, type ReactNode } from "react";
import { loadDiagramRenderer } from "./diagram.lazy.ts";
import { DiagramZoom } from "./picture-zoom.tsx";

/** One sanitized draw of a source: what a card keeps while its reader switches to the source and back. */
export interface DrawnDiagram {
  readonly source: string;
  readonly svg?: string;
  readonly failed?: boolean;
}

/**
 * Source stays readable while the renderer loads, and when parsing or sanitization fails. `drawn` is a draw this card
 * already holds for the same source: switching back from the source must show the diagram at once, rather than the
 * source text painted again for the tick the render takes (a reader sees that flash as the toggle not working).
 */
export function PeleDiagram({ source, fallback, drawn, onDrawn }: { readonly source: string; readonly fallback: ReactNode; readonly drawn?: DrawnDiagram; readonly onDrawn?: (drawn: DrawnDiagram) => void }) {
  const id = `pivot-pele-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const held = drawn?.source === source ? drawn : undefined;
  const [result, setResult] = useState<DrawnDiagram | undefined>(held);
  useEffect(() => {
    if (held !== undefined) return;
    let live = true;
    void loadDiagramRenderer()
      .then(({ renderDiagram }) => {
        const next = { source, svg: renderDiagram(source, id) };
        if (!live) return;
        setResult(next);
        onDrawn?.(next);
      })
      .catch(() => {
        const next = { source, failed: true };
        if (!live) return;
        setResult(next);
        onDrawn?.(next);
      });
    return () => {
      live = false;
    };
  }, [held, id, onDrawn, source]);

  if (result?.source !== source || result.svg === undefined) {
    return result?.source === source && result.failed ? (
      <div className="diagram-failed">
        {fallback}
        <span className="diagram-note" role="status">
          다이어그램을 그릴 수 없어 원문을 보여줍니다.
        </span>
      </div>
    ) : (
      fallback
    );
  }
  return (
    <DiagramZoom label="Pele 도식">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: Pele output passes the SVG sanitizer; links and images are disabled. */}
      <span className="diagram block" dangerouslySetInnerHTML={{ __html: result.svg }} />
    </DiagramZoom>
  );
}
