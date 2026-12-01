import { execFile } from "node:child_process";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { defineExtension, type ToolExecutionResult, type ToolRegistration } from "@earendil-works/pi-durable";
import { parseReviewHead } from "../../extensions/agent-subagent/src/review.ts";

const exec = promisify(execFile);

export async function archiveWorkspace(cwd: string, destination: string): Promise<void> {
  const partial = `${destination}.partial`;
  try {
    await mkdir(dirname(destination), { recursive: true });
    await exec("tar", ["-cf", partial, "-C", cwd, "."], { timeout: 30_000 });
    await rename(partial, destination);
  } finally {
    await rm(partial, { force: true });
  }
}

export function reviewReading(result: ToolExecutionResult) {
  const text = (result.output ?? []).flatMap((part) => part.type === "text" ? [part.text] : []).join("\n");
  const head = result.isError ? undefined : parseReviewHead(text);
  if (text.startsWith("review refused: this Ticket has had ") || text.startsWith("review refused: this request has had ") || text.startsWith("review refused: the reviewer ended without a verdict ")) return { verdict: "refused", text };
  if (head === undefined || text.includes("- The reviewer ended without a verdict. - no successful `verdict` call in the reviewer's transcript")) {
    return { verdict: "no_verdict", text };
  }
  return { verdict: head.verdict, text };
}

export function reviewSnapshotExtension(workDir: string, captureDir: string) {
  return defineExtension({
    name: "pivot.bench.review-snapshots",
    wraps: [{
      tool: "review",
      wrap: (inner: ToolRegistration): ToolRegistration => ({
        ...inner,
        // A sibling write in the same tool batch would otherwise race both archives.
        executionMode: "sequential",
        async execute(args, api, context) {
          const cwd = api.env?.cwd;
          if (cwd === undefined || await realpath(cwd).catch(() => undefined) !== workDir) return inner.execute(args, api, context);
          const id = String(api.taskId);
          const record = join(captureDir, `${id}.json`);
          const startMs = Date.now();
          async function note(data: object) {
            try {
              await mkdir(captureDir, { recursive: true });
              await writeFile(`${record}.partial`, JSON.stringify({ id, conversationId: api.conversationId, callId: api.callId, startMs, ...data }));
              await rename(`${record}.partial`, record);
            } catch (error) {
              console.error(`review snapshot record ${id}: ${String(error)}`);
            }
          }
          async function archive(side: string) {
            try {
              await archiveWorkspace(workDir, join(captureDir, `${id}-${side}.tar`));
            } catch (error) {
              console.error(`review snapshot ${id}-${side}: ${String(error)}`);
            }
          }
          await note({ verdict: "no_verdict", endMs: null, text: "Review did not finish capture." });
          await archive("before");
          let reading = { verdict: "no_verdict", text: "Review execution threw before returning a verdict." };
          try {
            const result = await inner.execute(args, api, context);
            reading = reviewReading(result);
            return result;
          } finally {
            const endMs = Date.now();
            await archive("after");
            await note({ ...reading, endMs });
          }
        },
      }),
    }],
  });
}
