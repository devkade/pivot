import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createFakeHostServices, runAgentContract } from "@pivot/extension-api/testing";
import { pivotExtension, suggestReply } from "../src/index.ts";

runAgentContract(() => ({
  extension: pivotExtension.create({}, createFakeHostServices({ entryId: "reply-policy" })).agent!,
  packageName: "@pivot/reply-policy",
}), "reply policy agent");

test("settled runs need no reminder and both historical cards keep their exact wording", () => {
  for (const ending of ["text", "loop"] as const) {
    assert.equal(suggestReply({ ending, unanswered: 0 }), undefined);
    const text = suggestReply({ ending, unanswered: 1 });
    const card = `[pivot] ${text}\nthreads: p:thread`;
    assert.equal(createHash("sha256").update(card).digest("hex"), ending === "loop"
      ? "d58fa98a30ba56dc742262f1ada59194b1f46da35305feabe131a738b9095411"
      : "44a60cb135d5ecf7d619b6f2ebf6999757e0c07b0b482cf8c4eac0c369aace9e");
  }
});
