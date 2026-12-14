// A display vocabulary and its opt-in reporting guidance for Main and Executors.
import { defineExtension, section } from "@earendil-works/pi-durable";
import { obj } from "@earendil-works/pi-schema";
import { definePivotExtensionDefinition, type ViewTerm } from "@pivot/extension-api";

// Adapted from pi-emphasis (see NOTICE). The pipe keeps multiword labels together in the tables and the guidance.
const core = {
  fail: "Failed|Blocked|Broken|Unsafe",
  attention: "Needs you|Decision|Unverified|Partial|Skipped|In progress|Pending|At risk",
  ok: "Done|Passed|Observed|Fixed|Live|Recommended|Keep",
  consequence: "Costs money|Destructive|Irreversible",
  work: "Brainstorm|Investigate|Preview|Implement|Qualify",
  ownership: "Owned|Shared|Foreign",
  context: "Inferred|New|Changed|Optional",
};
const also = {
  fail: "Fail|Failing|Error|Rejected|Down",
  attention: "Needs review|Waiting|Review|Todo|Stale|Draft",
  ok: "Pass|Ready|Merged|Safe|Verified|Shipped|Ok|Approved|Complete|Completed|Finished|Healthy",
};

const terms = (Object.keys(core) as (keyof typeof core)[]).flatMap(level =>
  `${core[level]}|${level in also ? also[level as keyof typeof also] : ""}`.split("|").filter(Boolean)
    .map((key): ViewTerm => ({ key: key.replaceAll(" ", "_"), role: "prose", level })),
);
const plain = (words: string) => words.split("|").join(", ");
const rest = core.attention.split("|").filter(word => word !== "Needs you" && word !== "Decision").join("|");

const work = "Brainstorm options, Investigate evidence, Preview or Implement a working result, Qualify proof";
const guidance = `Label every reply with a work kind (${work}), then put a marker like {{Done}} or {{Needs you}} before each sentence or bullet it names. Never invent a word.
- ${plain(core.fail)}: every failure or blocker. Needs you: only an action the person must take; Decision: only their call; ${plain(rest)}: other attention; every ask and unchecked claim gets one. ${plain(core.ok)}: settled. ${plain(core.consequence)}: consequence, beside the action it costs. ${plain(core.ownership)}: what you changed outside this task is created here, also used by others, or someone else's; say who else is affected. ${plain(core.context)}: context.
- Evidence: Observed is witnessed in the real system; Inferred reasoned from other signals and says what from; Unverified not checked. Run a check you can run instead.
- Every failure, attention, consequence or Inferred marker gets a bold lead-in ending in a colon with the one fact needed: **Do:** action and unblocks; **Next:** Decision options, pick, meanwhile; **Check:** fastest check and who; **Left:** remains; **Guard:** risk and guard; **Run:** how; **Unblock:** smallest; **Undo:** loss and recovery; **See:** where.
- One marker per bullet or table cell; a → sequence may label each step, a scoreboard counts on one line. Repeat Needs you and Decision in a long report's closing line. Keep markers out of headings, links, paths, commands, code and literal output. The sentence must read without the marker.`;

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
