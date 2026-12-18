// The catalogs Core stores surfaces with and the implementations the page draws them with are one contract: every
// component of `@pivot/a2ui`'s catalog has an entry in the page's registry, so a component the core starts sending
// cannot reach a page that quietly drops it, and a component on one side only fails before it can be drawn.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { CATALOGS } from "@pivot/a2ui";
import { SURFACE_CATALOG_CONTRACTS, SURFACE_LIMITS as SHARED_LIMITS } from "@pivot/extension-api/surface";
import { SURFACE_LIMITS as CORE_LIMITS } from "@pivot/core/surface";
import type * as InterviewModule from "../src/parts/interview.tsx";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, load } from "./tree.ts";

const report = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
const interview = await load<typeof InterviewModule>("parts/interview.tsx");
after(closeLoader);

test("the page's report registry implements exactly the shared report catalog", () => {
  assert.deepEqual(Object.keys(report.REPORT_REGISTRY).sort(), [...CATALOGS.report.components.keys()].sort(), "components in the report catalog");
  for (const [component, entry] of Object.entries(report.REPORT_REGISTRY)) {
    assert.equal(typeof (entry as { readonly render?: unknown }).render, "function", `report.${component}: draws its component`);
  }
  assert.equal(report.reportCatalog.catalog.id, CATALOGS.report.id, "the page draws the catalog the core stores with");
});

test("the page's interview registry draws exactly the shared interview catalog", () => {
  const registry = interview.INTERVIEW_REGISTRY as Readonly<Record<string, { readonly draw: unknown }>>;
  const catalog = SURFACE_CATALOG_CONTRACTS.interview.props;
  assert.deepEqual(Object.keys(registry).sort(), Object.keys(catalog).sort(), "components in the interview catalog");
  for (const [component, entry] of Object.entries(registry)) {
    assert.equal(typeof entry.draw, "function", `interview.${component}: draws its component`);
  }
});

test("core re-exports the shared extension-api caps", () => {
  assert.equal(CORE_LIMITS, SHARED_LIMITS);
});
