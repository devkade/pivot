// A message's pictures as it names them: the label in the text, the next label a paste takes, and what a paste leaves.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createActions } from "../src/state/actions/index.ts";
import { createStore, MAIN } from "../src/state/store.ts";
import { MESSAGE_MAX_BASE64, dropLabel, imageLabel, insertLabels, labelsIn, nextLabel, type Attachment } from "../src/state/attachments.ts";

const picture = (label: number): Attachment => ({ id: `id-${label}`, label, name: `pasted-${label}.png`, mimeType: "image/png", data: "AAAA" });

test("the last four encoded bytes fit, and a recalled draft over budget cannot post", async () => {
  const store = createStore();
  let posts = 0;
  const actions = createActions({
    store,
    client: { post: async () => { posts += 1; } } as never,
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    setTimeout: () => 0,
    randomId: () => crypto.randomUUID(),
  });
  const large = { ...picture(1), data: "A".repeat(MESSAGE_MAX_BASE64 - 4) };
  assert.deepEqual(actions.addAttachments(MAIN, [large]), [1]);
  assert.deepEqual(actions.addAttachments(MAIN, [picture(2), picture(3)]), [2]);
  assert.equal(await actions.send(MAIN, "가".repeat(400_000)), false, "the UTF-8 text and images together exceed the host limit");
  assert.equal(posts, 0);
  store.state.attachments.set("main", [large, picture(2), picture(3)]);
  assert.equal(await actions.send(MAIN, "look"), false);
  assert.equal(posts, 0);
  assert.equal(store.state.attachments.get("main")?.length, 3);
});

test("a label is the text the agent reads, the same in every language", () => {
  assert.equal(imageLabel(1), "[Image #1]");
  assert.equal(imageLabel(12), "[Image #12]");
});

test("the next label is one past the highest kept, so taking a picture out never renumbers another", () => {
  assert.equal(nextLabel([]), 1);
  assert.equal(nextLabel([picture(1)]), 2);
  assert.equal(nextLabel([picture(1), picture(2)]), 3);
  assert.equal(nextLabel([picture(2)]), 3, "a removed first picture leaves the second as #2 and the next as #3");
});

test("a paste lands where the caret was, and keeps its distance from the words already there", () => {
  assert.deepEqual(insertLabels("", { start: 0, end: 0 }, ["[Image #1]"]), "[Image #1]");
  assert.deepEqual(insertLabels("look at", { start: 7, end: 7 }, ["[Image #1]"]), "look at [Image #1]");
  assert.deepEqual(insertLabels("look at ", { start: 8, end: 8 }, ["[Image #1]"]), "look at [Image #1]", "no second space before");
  assert.deepEqual(insertLabels("here: ok", { start: 5, end: 6 }, ["[Image #1]"]), "here: [Image #1] ok", "a selection is what the label replaces");
});

test("two pictures pasted together are two labels, and no labels mean no change", () => {
  assert.equal(insertLabels("x", { start: 1, end: 1 }, ["[Image #1]", "[Image #2]"]), "x [Image #1] [Image #2]");
  assert.equal(insertLabels("x", { start: 1, end: 1 }, []), "x");
});

test("a text's labels are read in the order they appear, and a word that only looks like one is not a label", () => {
  assert.deepEqual(labelsIn("봐줘 [Image #1] 그리고 [Image #2]"), [1, 2]);
  assert.deepEqual(labelsIn("[Image #10] before [Image #2]"), [10, 2], "the numbers as written, not sorted");
  assert.deepEqual(labelsIn("no pictures here"), []);
  assert.deepEqual(labelsIn("[image #1] is not the label"), [], "the label is spelled one way, and the agent reads that way");
});

test("a draft's own labels count, so a paste after a reload takes a name the text does not already use", () => {
  assert.equal(nextLabel([], "[Image #1] 봐줘"), 2, "the words still name #1, though its picture did not survive the reload");
  assert.equal(nextLabel([picture(2)], "[Image #1]"), 3, "the higher of the two wins");
});

test("taking a picture out takes its label out and brings the ones above it down", () => {
  assert.equal(dropLabel("봐줘 [Image #1] [Image #2]", 1), "봐줘 [Image #2]".replace("#2", "#1"));
  assert.equal(dropLabel("[Image #1] 과 [Image #2] 와 [Image #3]", 2), "[Image #1] 과 와 [Image #2]", "the person's own words between the labels stay as they wrote them");
  assert.equal(dropLabel("그냥 글", 1), "그냥 글", "a label with no picture is the person's own text and stays");
  assert.equal(dropLabel("[Image #2] 만", 1), "[Image #1] 만", "a label above the one taken comes down even when it is the only one");
});
