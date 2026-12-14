// The update chip's buttons: one press starts the pull with its install and page build, or the restart a person chooses,
// or sets a prepared update aside. The action answers at once and the work reports through the chip's own state, so a
// press that installs dependencies and builds the page keeps the page responsive; a press that takes minutes is polled
// here until the phase settles.

import type { UpdateInfo, UpdatePrepareInfo } from "../types.ts";
import { refreshUpdate, rememberUpdate } from "./lists.ts";
import { type Context, message } from "./context.ts";
import { announce } from "./connection.ts";

/** How often a press that is still preparing looks again, and how long it keeps looking. */
const POLL_EVERY_MS = 2_000;
const POLL_LIMIT = 450;

/** One press of the chip: what the host answered, said in the page's own words. */
type Asked = { readonly result: "started" | "current" | "restarting" | "queued" | "canceled" | "refused"; readonly detail?: string };

function wordsOf(asked: Asked): string {
  if (asked.result === "started") return "업데이트를 시작했습니다. 동기화와 설치, 콘솔 빌드가 끝나면 재시작을 고를 수 있습니다";
  if (asked.result === "current") return "이미 최신입니다. restart가 필요하면 재시작만 하면 됩니다";
  if (asked.result === "restarting") return "재시작을 요청했습니다. 새 프로세스가 열리면 이 페이지가 새 빌드로 다시 열립니다";
  if (asked.result === "queued") return `작업이 끝나면 재시작합니다${asked.detail === undefined ? "" : ` (${asked.detail})`}`;
  if (asked.result === "canceled") return "준비된 업데이트를 그만두었습니다. 지금 코드로 계속 실행합니다";
  return `업데이트를 시작하지 못했습니다: ${asked.detail ?? "이유를 읽지 못했습니다"}`;
}

async function ask(ctx: Context, body: Record<string, string>): Promise<Asked | undefined> {
  try {
    return await ctx.client.post<Asked>("/api/update", body);
  } catch (error) {
    announce(ctx, `업데이트를 실행하지 못했습니다: ${message(error)}`);
    return undefined;
  }
}

/** The chip's three presses: prepare an update, restart now or after the work, and set a prepared one aside. */
export const updateActions = (ctx: Context) => {
  /** Poll the chip's state while a press is still preparing, so the phase a person reads changes without a reload. */
  function follow(prepare: UpdatePrepareInfo | undefined, left = POLL_LIMIT): void {
    if ((prepare?.phase !== "preparing" && !prepare?.restart) || left <= 0) return;
    ctx.setTimeout(() => {
      void refreshUpdate(ctx).then(() => follow(ctx.state.update?.prepare, left - 1));
    }, POLL_EVERY_MS);
  }

  async function run(body: Record<string, string>): Promise<void> {
    const asked = await ask(ctx, body);
    if (asked === undefined && !body.requestId) return;
    if (asked?.result === "started" && body.action === "release-v1") announce(ctx, "게시된 릴리스 검증 후 서비스를 재시작합니다");
    else if (asked) announce(ctx, asked.result === "started" && body.requestId ? "표시된 버전으로 동기화를 시작했습니다" : asked.result === "current" && asked.detail ? asked.detail : wordsOf(asked));
    await refreshUpdate(ctx);
    follow(ctx.state.update?.prepare);
  }

  return {
    /** Pull the channel, install what the lock needs and build the page: one press, and nothing runs without it. */
    applyUpdate: (displayed: UpdateInfo) => {
      if (displayed.kind === "release") {
        const pin = displayed.versions.newest?.pin;
        return pin && !displayed.releaseBlocked ? run({ action: "release-v1", pin }) : refreshUpdate(ctx);
      }
      const base = displayed.versions.installed?.commit;
      const target = displayed.versions.newest?.commit;
      if (!base || !target) {
        announce(ctx, "업데이트 대상을 다시 확인하세요");
        return refreshUpdate(ctx);
      }
      if (displayed.devUpdate === 2 && displayed.channel === "dev") {
        const requestId = crypto.randomUUID();
        rememberUpdate(requestId);
        return run({ action: "dev-v2", base, target, requestId });
      }
      return run({ action: "apply", base, target });
    },
    /** Restart now, or once the work a person asked to finish has ended (`after-work`). */
    restartUpdate: (when: "now" | "after-work") => run({ action: "restart", when }),
    /** Set a prepared update aside: the running process stays, and the tree keeps the code already pulled. */
    cancelUpdate: (requestId?: string) => run({ action: "cancel", ...(requestId && { requestId }) }),
    checkDev: () => run({ action: "check-dev" }),
  };
};
