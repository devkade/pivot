// The Jobs panel: the background shell jobs Pivot started and has not finished with. A job is a command that outlived
// the tool call that started it, so without this list nothing on the page would show that it runs
// (`.scratch/main-never-blocks/issues/02`, "Seen").

import { el } from "./transcript.js";

const age = (startedAtMs, now) => {
  const seconds = Math.max(0, Math.round((now - startedAtMs) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  return `${Math.round(seconds / 3600)}h`;
};

const ownerOf = (job) => (job.owner.kind === "main" ? "main" : `ticket ${job.owner.ticketId}`);

const stateOf = (job) => {
  if (job.state.kind === "running") return "running";
  if (job.state.kind === "finished") return `exit ${job.state.exitCode}`;
  if (job.state.kind === "killed") return `killed: ${job.state.reason}`;
  return "lost";
};

/** Renders the list into `box` and returns a refresh function. `api(path, init)` is the page's own fetch helper. */
export function mountJobs(box, api) {
  let items = [];
  let error = "";
  let busy = undefined;

  async function kill(id) {
    busy = id;
    error = "";
    render();
    try {
      await api(`/api/jobs/${encodeURIComponent(id)}/kill`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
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
      const button = el("button", "job-kill", "kill");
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
    frag.append(el("h2", "panel-heading", "Shell jobs"));
    frag.append(el("p", "ext-lead", "Commands still running after the call that started them. A job Main owns moves to a ticket of its own."));
    if (error) frag.append(el("p", "ext-error", error));
    if (items.length === 0) frag.append(el("p", "ext-note", "no jobs"));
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
