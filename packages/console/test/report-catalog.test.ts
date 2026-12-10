// Core's surface catalogs and the page's registries are two statements of one contract: the components and the props
// each one allows. This test compares them so a prop the core starts sending cannot reach a page that quietly ignores
// it, and a component on one side only fails before it can be stored or drawn.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { SURFACE_CATALOG_CONTRACTS, SURFACE_LIMITS as CORE_LIMITS } from "@pivot/core/surface";
import type * as InterviewModule from "../src/parts/interview.tsx";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import type * as SurfaceModule from "../src/parts/surface.tsx";
import { closeLoader, load } from "./tree.ts";

const report = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
const interview = await load<typeof InterviewModule>("parts/interview.tsx");
const frame = await load<typeof SurfaceModule>("parts/surface.tsx");
after(closeLoader);

const sameCatalog = (registry: Readonly<Record<string, { readonly props: readonly string[] }>>, catalog: Readonly<Record<string, readonly string[]>>, name: string): void => {
  assert.deepEqual(Object.keys(registry).sort(), Object.keys(catalog).sort(), `components in the ${name} catalog`);
  for (const [component, entry] of Object.entries(registry)) {
    const fromCore = [...(catalog[component] ?? [])].sort();
    const drawn = [...entry.props].sort();
    assert.deepEqual(
      { missing: fromCore.filter((prop) => !drawn.includes(prop)), unknown: drawn.filter((prop) => !fromCore.includes(prop)) },
      { missing: [], unknown: [] },
      `${name}.${component}: props the core sends against the props the page draws`,
    );
  }
};

test("the page's report registry draws exactly the core's report catalog", () => {
  sameCatalog(report.REPORT_REGISTRY, SURFACE_CATALOG_CONTRACTS.report.props, "report");
});

test("the page's interview registry draws exactly the core's interview catalog", () => {
  sameCatalog(interview.INTERVIEW_REGISTRY, SURFACE_CATALOG_CONTRACTS.interview.props, "interview");
});

test("the frame's caps are the core's caps", () => {
  assert.deepEqual(frame.SURFACE_LIMITS, CORE_LIMITS);
});
