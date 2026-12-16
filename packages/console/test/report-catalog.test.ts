// Core's surface catalogs and the page's registries are two statements of one contract: the components and the props
// each one allows. This test compares them so a prop the core starts sending cannot reach a page that quietly ignores
// it, and a component on one side only fails before it can be stored or drawn.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { SURFACE_CATALOG_CONTRACTS, SURFACE_LIMITS as SHARED_LIMITS } from "@pivot/extension-api/surface";
import { SURFACE_LIMITS as CORE_LIMITS } from "@pivot/core/surface";
import type * as InterviewModule from "../src/parts/interview.tsx";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import { closeLoader, load } from "./tree.ts";

const report = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
const interview = await load<typeof InterviewModule>("parts/interview.tsx");
after(closeLoader);

const sameCatalog = (registry: Readonly<Record<string, { readonly draw: unknown }>>, catalog: Readonly<Record<string, readonly string[]>>, name: string): void => {
  assert.deepEqual(Object.keys(registry).sort(), Object.keys(catalog).sort(), `components in the ${name} catalog`);
  for (const [component, entry] of Object.entries(registry)) {
    assert.equal(typeof entry.draw, "function", `${name}.${component}: draws its component`);
  }
};

test("the page's report registry draws exactly the shared report catalog", () => {
  sameCatalog(report.REPORT_REGISTRY, SURFACE_CATALOG_CONTRACTS.report.props, "report");
});

test("the page's interview registry draws exactly the shared interview catalog", () => {
  sameCatalog(interview.INTERVIEW_REGISTRY, SURFACE_CATALOG_CONTRACTS.interview.props, "interview");
});

test("core re-exports the shared extension-api caps", () => {
  assert.equal(CORE_LIMITS, SHARED_LIMITS);
});
