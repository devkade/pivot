// The Jobs panel: the background shell jobs Pivot started and has not finished with. A job is a command that outlived
// the tool call that started it, so without this list nothing on the page would show that it runs
// (`.scratch/main-never-blocks/issues/02`, "Seen").

import { el } from "./transcript.js";

const age = (startedAtMs, now) => {
  const seconds = Math.max(0, Math.round((now - startedAtMs) / 1000));
  if (seconds < 60) return `${seconds}초`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}분`;
  return `${Math.round(seconds / 3600).toLocaleString("ko-KR")}시간`;
};

const ownerOf = (job) => (job.owner.kind === "main" ? "Main" : `Ticket ${job.owner.ticketId}`);

const stateOf = (job) => {
  if (job.state.kind === "running") return "실행 중";
  if (job.state.kind === "finished") return `종료 코드 ${job.state.exitCode.toLocaleString("ko-KR")}`;
  if (job.state.kind === "killed") return `강제 종료: ${job.state.reason}`;
  return "유실";
};

/**
 * Renders the list into `box` and returns a refresh function. `api(path, init)` is the page's own fetch helper;
 * `announce(text)` says on the status line what a kill did.
 */
export function mountJobs(box, api, announce) {
  let items = [];
  let error = "";
  let busy;

  async function kill(id) {
    busy = id;
    error = "";
    render();
    try {
      await api(`/api/jobs/${encodeURIComponent(id)}/kill`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      announce(`${id} 작업을 강제 종료했습니다`);
    } catch (failure) {
      error = `${id}: ${failure.message ?? String(failure)}`;
    }
    busy = undefined;
    await refresh();
  }

  function row(job, now) {
    const line = el("div", `job-row${job.state.kind === "running" ? "" : " off"}`);
    const name = el("div", "job-name");
    name.append(el("span", "job-id", job.id), el("span", "job-command", job.command));
    name.append(el("span", "job-meta", `${ownerOf(job)} \u00b7 ${stateOf(job)} \u00b7 ${age(job.startedAtMs, now)} \u00b7 ${job.out}`));
    line.append(name);
    if (job.state.kind === "running") {
      const button = el("button", "job-kill", "강제 종료");
      button.type = "button";
      button.disabled = busy !== undefined;
      button.addEventListener("click", () => void kill(job.id));
      line.append(button);
    }
    return line;
  }

  function render() {
    const now = Date.now();
    const frag = document.createDocumentFragment();
    frag.append(el("p", "ext-lead", "도구 호출이 끝난 뒤에도 실행 중인 명령입니다. Main에서 시작한 작업은 별도 Ticket으로 옮겨집니다."));
    if (error) frag.append(el("p", "ext-error", error));
    if (items.length === 0) frag.append(el("p", "ext-note", "작업이 없습니다"));
    for (const job of items) frag.append(row(job, now));
    box.replaceChildren(frag);
  }

  async function refresh() {
    try {
      items = (await api("/api/jobs")).items;
      error = "";
    } catch (failure) {
      error = failure.message ?? String(failure);
    }
    render();
  }

  return refresh;
}
