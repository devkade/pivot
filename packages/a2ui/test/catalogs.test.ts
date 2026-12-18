// The two Pivot catalogs the A2UI v1.0 library validates with: the component and prop names Core writes today, the
// catalog document `Catalog.toJson()` makes, and the strict schema that refuses a prop the catalog does not declare.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PayloadValidator, STRICT_VALIDATION } from "@a2ui/web_core";
import { SURFACE_CATALOGS, type SurfaceCatalogName } from "@pivot/extension-api/surface";
import { CATALOG_ROOTS, CATALOGS, INTERVIEW_COMPONENTS, REPORT_COMPONENTS } from "../src/index.ts";

const names: readonly SurfaceCatalogName[] = ["report", "interview"];

// The catalog Pivot stores a surface with: every component and every prop the core may write. A change here is a change
// to the stored format, so it is pinned rather than derived.
const STORED: Readonly<Record<SurfaceCatalogName, { readonly root: string; readonly props: Readonly<Record<string, readonly string[]>> }>> = {
  report: {
    root: "Report",
    props: {
      Report: ["children"],
      Lead: ["text"],
      Prose: ["text"],
      How: ["text"],
      Changed: ["lines", "files"],
      Picture: ["picture"],
      Commands: ["items"],
      BeforeAfter: ["before", "after", "beforeLabel", "afterLabel"],
      Observation: ["claim", "raw"],
      Unavailable: ["text"],
      Evidence: ["text"],
      Next: ["question", "options"],
      Differences: ["text"],
    },
  },
  interview: {
    root: "Interview",
    props: {
      Interview: ["title", "children"],
      Question: ["questionId", "kind", "text", "options", "selection", "value", "input", "state", "blocking", "required", "recommended"],
      Option: ["key", "label", "result", "recommended", "preview"],
      FreeText: ["questionId", "value", "placeholder"],
      AnswerState: ["state", "answeredAt", "by"],
      Submit: ["label", "enabled"],
    },
  },
};

test("each catalog names the catalog id the stored surface names and speaks protocol 1.0", () => {
  for (const name of names) {
    assert.equal(CATALOGS[name].id, SURFACE_CATALOGS[name]);
    assert.equal(CATALOGS[name].protocolVersion, "1.0");
  }
});

test("the components, their roots and every prop name are the ones a stored surface is written with", () => {
  for (const name of names) {
    const stored = STORED[name];
    assert.equal(CATALOG_ROOTS[name], stored.root, `${name} root`);
    assert.deepEqual([...CATALOGS[name].components.keys()].sort(), Object.keys(stored.props).sort(), `${name} components`);
    for (const [component, api] of CATALOGS[name].components) {
      const declared = Object.keys((api.schema as unknown as { shape: Record<string, unknown> }).shape).sort();
      assert.deepEqual(declared, [...(stored.props[component] ?? [])].sort(), `${name}.${component} props`);
    }
  }
  assert.equal(REPORT_COMPONENTS.Report?.name, "Report");
  assert.equal(INTERVIEW_COMPONENTS.Question?.name, "Question");
});

test("toJson writes the v1.0 catalog document with the anyComponent union and its discriminator", () => {
  for (const name of names) {
    const document = CATALOGS[name].toJson() as {
      readonly protocolVersion?: unknown;
      readonly catalogId?: unknown;
      readonly components?: Record<string, unknown>;
      readonly $defs?: { readonly anyComponent?: { readonly discriminator?: { readonly propertyName?: unknown } } };
    };
    assert.equal(document.protocolVersion, "1.0");
    assert.equal(document.catalogId, SURFACE_CATALOGS[name]);
    assert.deepEqual(Object.keys(document.components ?? {}).sort(), [...CATALOGS[name].components.keys()].sort());
    assert.equal(document.$defs?.anyComponent?.discriminator?.propertyName, "component");
  }
});

test("a strict validator accepts a component Core writes and refuses an undeclared prop or component", () => {
  const report = new PayloadValidator(CATALOGS.report, STRICT_VALIDATION);
  report.validateComponent({ id: "lead", component: "Lead", text: { "@path": "/content/lead" } });
  report.validateComponent({ id: "root", component: "Report", children: ["lead"] });
  assert.throws(() => report.validateComponent({ id: "root", component: "Report", children: [], extra: 1 }), /Unrecognized key/);
  assert.throws(() => report.validateComponent({ id: "x", component: "Matrix" }), /Matrix/);

  const interview = new PayloadValidator(CATALOGS.interview, STRICT_VALIDATION);
  interview.validateComponent({ id: "q0", component: "Question", questionId: "q0", kind: "choice", text: { "@path": "/content/questions/q0/text" }, blocking: false });
  assert.throws(() => interview.validateComponent({ id: "q0", component: "Question", questionId: "q0", unknown: true }), /Unrecognized key/);
});
