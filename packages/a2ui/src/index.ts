// `@pivot/a2ui`: Pivot's Report and Interview A2UI v1.0 catalogs (strict Zod component APIs), the component id
// normalization a stored surface is read with, and the admission gate Core checks every stored surface through. Core
// (Node) and the Console (browser) both import this package; the React renderer and Lit are not in it.

export { cardNumbering, interviewMessages, questionKind } from "./interview.ts";
export { CATALOG_ROOTS, CATALOGS, INTERVIEW_COMPONENTS, REPORT_COMPONENTS } from "./catalogs.ts";
export { isValidUax31Identifier, normalizeSurfaceIds, uax31ComponentId } from "./ids.ts";
export { checkSurface, inspectSurface, SURFACE_ID, type SurfaceInspection, type SurfaceRefusal } from "./validate.ts";
/** The A2UI v1.0 wire types a stored surface is written with: the official messages and Pivot's component payload. */
export type {
  CreateSurfaceMessage,
  ReportSurface,
  SurfaceComponent,
  SurfaceMessage,
  SurfaceValue,
  UpdateComponentsMessage,
  UpdateDataModelMessage,
} from "./wire.ts";
