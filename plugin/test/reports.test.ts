import assert from "node:assert/strict";
import { it } from "node:test";
import { comparisonScale, flowSteps } from "../reports.ts";

it("only charts comparable quantities and explicitly ordered steps", () => {
	assert.deepEqual(comparisonScale({ before: "0 ms", after: "2.5 ms" }), { before: 0, after: 100 });
	for (const before of ["1 s", "1", "**1 ms**", "-1 ms", "about 1 ms", "1 ms per request"])
		assert.equal(comparisonScale({ before, after: "2 ms" }), undefined);
	assert.equal(comparisonScale({ before: "0%", after: "0%" }), undefined);
	assert.deepEqual(flowSteps("Flow: 저장 → 확인 → 목록"), ["저장", "확인", "목록"]);
	for (const text of ["A → B", "Flow: A", "Flow: A →  → B"]) assert.equal(flowSteps(text), undefined);
});
