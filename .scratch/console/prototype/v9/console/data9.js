// v9's fake data: prototype v8's (../../v8/data.js) plus one Ticket that fails, so the console has a failure to show:
// T-110 runs out of disk on the node at 09:06, and a retry after clearing the build cache finishes it.

import * as V8 from "../../v8/data.js";
export const { BASE, MAIN_MODEL, HOSTS, MAIN_SCRIPT, FILES, IMAGES, DIFFS, DIAGRAMS } = V8;

const EXEC = { model: "anthropic/claude-sonnet-5-5", thinkingLevel: "medium" };
const say = (text) => ({ e: [{ kind: "assistant", text, ...EXEC }] });
const think = (text) => ({ e: [{ kind: "thinking", text }] });
const fromMain = (text) => ({ e: [{ kind: "user", text, tag: "from Main" }] });
const call = (tool, args, result, isError = false) => ({ e: [{ kind: "tool_call", tool, args: JSON.stringify(args) }, { kind: "tool_result", tool, text: result, isError }] });
const prog = (step) => call("progress", { step }, "ok");
const term = (...lines) => ({ term: lines });

export const TICKETS = {
  ...V8.TICKETS,
  "T-110": {
    title: "Rebuild the vault search index",
    host: "node",
    start: 2,
    cwd: "~/.pivot/agent/tickets/T-110/work",
    files: [],
    steps: [
      [0, fromMain("Brief: rebuild the vault search index on the node; the old one misses notes added since 11-20. Done when `npm run index` finishes and a search for \"lecture 9\" finds the new note.")],
      [1, call("read", { path: "/Users/devkade/src/pkm/index/config.json" }, "{ \"vault\": \"~/src/pkm/Kadisian\", \"out\": \"~/src/pkm/index/out\", \"cache\": \"~/src/pkm/index/.cache\" }")],
      [0, think("The config writes the index next to a build cache. A full rebuild needs room for both until the swap.")],
      [1, term("$ npm run index", "> pkm-index@1.4.0 index", "> node build.ts --full", "  scanning 4,812 notes …", "  embedding 4,812 notes … 61%", "Error: ENOSPC: no space left on device, write '.cache/emb-3.bin'", "npm ERR! code 1", "")],
      [0, call("bash", { command: "npm run index" }, "scanning 4,812 notes …\nembedding 4,812 notes … 61%\nError: ENOSPC: no space left on device, write '.cache/emb-3.bin'\nnpm ERR! code 1", true)],
      [0, call("bash", { command: "df -h /Users/devkade" }, "Filesystem  Size  Used Avail Capacity\n/dev/disk3s5  460G  447G  13G  97%")],
      [1, { fail: {
        topic: "index build failed: the node's disk is full",
        summary: "`npm run index` stopped at 61 % with **ENOSPC**: the node (MacBook) has 13 GB free, 97 % used. The old build cache in `.cache/` holds 21 GB.",
        why: "Main could not decide it: clearing the cache deletes files on your machine.",
        question: "The index build ran out of disk. What now?",
        options: ["Clear the build cache and retry", "Drop the Ticket"],
      } }],
    ],
    retry: [
      [0, prog("clearing the build cache")],
      [1, call("bash", { command: "rm -rf ~/src/pkm/index/.cache && df -h /Users/devkade" }, "Filesystem  Size  Used Avail Capacity\n/dev/disk3s5  460G  426G  34G  93%")],
      [1, term("$ npm run index", "  scanning 4,812 notes …", "  embedding 4,812 notes … 100%", "  wrote out/index.bin (1.9 GB)", "")],
      [0, call("bash", { command: "npm run index" }, "embedding 4,812 notes … 100%\nwrote out/index.bin (1.9 GB)")],
      [1, call("bash", { command: "node search.ts \"lecture 9\"" }, "1. adl/lecture-09-summary.md  0.91\n2. adl/lecture-08.md  0.64")],
      [0, say("The index is rebuilt after clearing the 21 GB build cache: a search for \"lecture 9\" finds the new summary first.")],
      [0, { done: "T-110 is done: the vault index is rebuilt and finds the lecture 9 summary. The node has 34 GB free after the cache was cleared." }],
    ],
    done: "T-110 is done: the vault index is rebuilt.",
  },
};
