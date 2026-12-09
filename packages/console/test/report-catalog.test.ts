// Core's report catalog and the page's registry are two statements of one contract: the components and the props each
// one allows. This test compares them so a prop the core starts sending cannot reach a page that quietly ignores it, and
// a component on one side only fails before it can be stored or drawn.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { SURFACE_CATALOG_CONTRACTS, SURFACE_LIMITS as CORE_LIMITS } from "@pivot/core/surface";
import type * as ReportSurfaceModule from "../src/parts/report-surface.tsx";
import type * as SurfaceModule from "../src/parts/surface.tsx";
import { closeLoader, load } from "./tree.ts";

const report = await load<typeof ReportSurfaceModule>("parts/report-surface.tsx");
const frame = await load<typeof SurfaceModule>("parts/surface.tsx");
after(closeLoader);

test("the page registry draws exactly the core's report catalog, component by component", () => {
  const catalog = SURFACE_CATALOG_CONTRACTS.report.props;
  assert.deepEqual(Object.keys(report.REPORT_REGISTRY).sort(), Object.keys(catalog).sort(), "components in the report catalog");
  for (const [name, entry] of Object.entries(report.REPORT_REGISTRY)) {
    const fromCore = [...(catalog[name] ?? [])].sort();
    const drawn = [...entry.props].sort();
    assert.deepEqual(
      { missing: fromCore.filter((prop) => !drawn.includes(prop)), unknown: drawn.filter((prop) => !fromCore.includes(prop)) },
      { missing: [], unknown: [] },
      `report.${name}: props the core sends against the props the page draws`,
    );
  }
});

test("the frame's caps are the core's caps", () => {
  assert.deepEqual(frame.SURFACE_LIMITS, CORE_LIMITS);
});
