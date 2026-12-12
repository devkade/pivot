import { useEffect, useId, useState, type ReactNode } from "react";
import { DiagramZoom } from "./picture-zoom.tsx";

/** Source stays readable while the renderer loads, and when parsing or sanitization fails. */
export function PeleDiagram({ source, fallback }: { readonly source: string; readonly fallback: ReactNode }) {
  const id = `pivot-pele-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const [result, setResult] = useState<{ readonly source: string; readonly svg?: string; readonly failed?: boolean }>();
  useEffect(() => {
    let live = true;
    void import("./diagram.ts").then(({ renderDiagram }) => {
      const svg = renderDiagram(source, id);
      if (live) setResult({ source, svg });
    }).catch(() => {
      if (live) setResult({ source, failed: true });
    });
    return () => { live = false; };
  }, [id, source]);

  if (result?.source !== source || result.svg === undefined) {
    return result?.source === source && result.failed ? (
      <div className="diagram-failed">{fallback}<span className="diagram-note" role="status">다이어그램을 그릴 수 없어 원문을 보여줍니다.</span></div>
    ) : fallback;
  }
  return (
    <DiagramZoom label="Pele 도식">
      {/* biome-ignore lint/security/noDangerouslySetInnerHtml: Pele output passes the SVG sanitizer; links and images are disabled. */}
      <span className="diagram block" dangerouslySetInnerHTML={{ __html: result.svg }} />
    </DiagramZoom>
  );
}
