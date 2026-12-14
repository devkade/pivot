// A display vocabulary and its opt-in writing guidance for Main and Executors.
import { defineExtension, section } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type ViewTerm } from "@pivot/extension-api";

// Vocabulary from pi-emphasis (see NOTICE). Keys encode spaces as underscores.
const words = {
  ok: "Done Passed Observed Fixed Live Recommended Keep Pass Ready Merged Safe Verified Shipped Ok Approved Complete Completed Finished Healthy",
  fail: "Failed Blocked Broken Unsafe Fail Failing Error Rejected Down",
  attention: "Needs_you Decision Unverified Partial Skipped In_progress Pending At_risk Needs_review Waiting Review Todo Stale Draft",
  consequence: "Costs_money Destructive Irreversible",
  work: "Brainstorm Investigate Preview Implement Qualify",
  ownership: "Owned Shared Foreign",
  context: "Inferred New Changed Optional",
};

const terms = Object.entries(words).flatMap(([level, keys]) =>
  keys.split(" ").map((key): ViewTerm => ({ key, role: "prose", level: level as keyof typeof words })),
);

const guidance = `In replies and summaries, put a short status before the fact it describes, e.g. {{Done}} or {{Needs you}}. Use at most one per bullet or row. Keep the sentence clear without it. Give the next action for a failure, risk or decision. Keep markers out of code, links, headings and quoted output. Choose from Done, Passed, Observed, Failed, Blocked, Needs you, Decision, Unverified, At risk, Irreversible, Investigate, Owned, Shared, Inferred, Optional.`;

/** Adds no tools, panels, external reads or persistent state. */
export const pivotExtension = definePivotExtensionDefinition({
  contracts: { view: "view/1", agent: "agent/1" },
  settingsSchema: obj({}),
  create() {
    return {
      view: { version: "view/1", catalogs: [{ id: "pivot.emphasis.v1", terms }] },
      agent: {
        kind: "agent", scope: "both",
        durable: defineExtension({ name: "pivot.emphasis", sections: [section("emphasis", () => guidance)] }),
      },
    };
  },
});
