import { REPORT_CATALOG_ID, type ReportSurfaceInput } from "@pivot/extension-api";

export const REPORT_SURFACE: ReportSurfaceInput = {
  messages: [
    { version: "v0.9", createSurface: { surfaceId: "report", catalogId: REPORT_CATALOG_ID } },
    { version: "v0.9", updateComponents: { surfaceId: "report", components: [{ id: "root", component: "Report" }] } },
    { version: "v0.9", updateDataModel: { surfaceId: "report", path: "/", value: {
      lead: "Private console lead", how: "Wrote the file", changed: { lines: ["+ hello.txt"], files: ["hello.txt"] },
      picture: { type: "tree", lines: ["hello.txt"] }, commands: [{ command: "cat hello.txt", output: ["hi"] }],
      next: { question: "What next?", options: [{ label: "Nothing", result: "No changes" }] }, differences: "none",
    } } },
  ],
};
