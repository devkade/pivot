// Verify and promote the approved candidate before advancing the developer's checkout.
import { cp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { pageApi } from "../console-page.ts";
import { gitIn, type Git } from "../panels/update-check.ts";
import type { SupervisorDeps } from "../supervisor.ts";
import { directory, discard, regular, withLease } from "./journal.ts";
import { installOwedNow, planUpdate } from "./plan.ts";
import { atomic, failed, readRequest, saveRequest } from "./request.ts";
import { checkCandidate, checkPage, checkRange, loadCandidate, publishVerified } from "./stage.ts";

interface Activation {
  root: string;
  git: Git;
  live(): string;
  version?(): string | undefined;
  paused(): boolean;
  exclusive(): Promise<void>;
  checks(repo: string): Promise<{ ok: boolean }>;
  advance(paths: string[], target: string): Promise<void>;
  activated(source: string): void;
}

/** Resolve a verified boot tree below the instance directory, never an arbitrary saved path. */
export async function savedRoot(root: string, checkout: string): Promise<string> {
  const text = await regular(join(root, "active")).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!text) return checkout;
  const { id, target } = JSON.parse(text);
  if (!/^\d+-[a-f0-9-]{36}$/.test(id)) throw new Error("invalid active root");
  const repo = await directory(join(await directory(join(root, id)), "repo"));
  const git = gitIn(repo);
  if ((await git("rev-parse", "HEAD")).trim() !== target || (await git("status", "--porcelain")).trim() || await installOwedNow(repo)) throw new Error("active generation changed");
  return repo;
}

/** Bind the user's request to the staged proof and serialize promotion with checkout writers. */
export function activateDev(options: Activation): NonNullable<SupervisorDeps["devUpdate"]> {
  const { root, git } = options;
  return async (reason, run) => {
    const [, requestId, id, hash] = reason.split(" ");
    if (!requestId || !id || !hash) return;
    let request = await readRequest(root);
    if (!request || request.requestId !== requestId || request.stage !== "handover") return;
    let keep = true;
    let recovery = "기존 버전 유지";
    try {
      // Only receipt of the IPC request transfers ownership away from the child.
      request = { ...request, claimed: true };
      await saveRequest(root, request);
      const job = await loadCandidate(root, id, hash);
      const { base, target, page } = job;
      if (job.channel !== "dev" || job.requestId !== requestId || base !== request.base || target !== request.target) throw new Error("approval changed");
      keep = false;
      const source = await checkCandidate(root, job);
      const paths = (await git("diff", "--name-only", "--no-renames", "-z", base, target)).split("\0").filter(Boolean);
      const liveVersion = options.version?.();
      const missed = job.restart && liveVersion && liveVersion !== base
        ? (await git("diff", "--name-only", "--no-renames", "-z", liveVersion, base)).split("\0").filter(Boolean) : [];
      const plan = planUpdate({ source: "checkout", paths: [...missed, ...paths], active: { installOwed: false }, target: { commit: target } });
      if (plan.blocks.length || (plan.needs.includes("console") && !page)) throw new Error("unsupported plan");
      const isolated = job.install === "isolated";
      const restart = !!job.restart || plan.needs.includes("restart") || plan.needs.includes("deps") || (isolated && !page && !plan.needs.length);
      const extensions = plan.needs.includes("reload");
      if (plan.needs.length && !isolated) throw new Error("candidate installation missing");
      if (isolated && !(await options.checks(source)).ok) throw new Error("candidate checks failed");
      const assets = "packages/console/dist";
      const live = options.live();
      if (isolated) await cp(join(live, assets), join(source, assets), { recursive: true });
      const api = page && pageApi(await readFile(join(await checkPage(root, source, target, page), "index.html"), "utf8"));
      const approved = request;
      await withLease(git, Date.now, async (owner) => {
        const check = async () => {
          await checkRange(git, job);
          await options.exclusive();
          await owner();
          if (options.paused()) throw new Error("paused");
        };
        await check();
        if (page) await publishVerified(root, source, target, page, check);
        await checkCandidate(root, job);
        // A process or a late extension import can still reference the tree if final bookkeeping fails.
        keep = isolated;
        const result = await run({
          ok: true, output: "", source, target, requestId, ...(api && { api }),
          async current() {
            await check();
            return true;
          },
          async publish(current, replacing) {
            await checkCandidate(root, job);
            await check();
            if (!current()) throw new Error("generation changed");
            if (page && !replacing) await publishVerified(root, source, target, page, check, live);
          },
          async verify() {
            request = { ...approved, stage: "verifying" };
            await saveRequest(root, request);
          },
        }, restart, extensions);
        if (result.switched) options.activated(source);
        recovery = "서버 적용 완료 · checkout 상태 확인 필요";
        request = { ...approved, stage: "verifying", generation: result.generation, safe: target };
        if (isolated) await atomic(root, "active", JSON.stringify({ id, target }));
        await check();
        if (base !== target) await options.advance(paths, target);
        await saveRequest(root, { ...request, stage: "complete" });
      });
    } catch (error) {
      if (error instanceof Error && error.message === "another supervisor watches this checkout") recovery = "다른 supervisor도 이 checkout을 사용 중입니다. 하나만 실행한 뒤 다시 시도하세요";
      const record = await regular(join(root, "handover.json")).then((text) => JSON.parse(text)).catch(() => undefined);
      if (record?.requestId === requestId) {
        if (record.stage === "restored" || record.stage === "cancelled") keep = false;
        if (record.stage === "cancelled" && record.failure?.includes("drain failed")) recovery = "진행 중인 요청을 마치지 못했습니다. 기존 버전으로 계속 실행합니다";
        if (record.stage === "restored") recovery = "이전 세대 복구 완료";
        if (record.stage === "failed") recovery = "복구 실패 · 수동 확인 필요";
      }
      await saveRequest(root, failed(request, recovery));
    } finally {
      if (!keep) await discard(root, id);
    }
  };
}
