// The Extensions view: the settings file's extension entries, each with an on/off switch and, for an entry whose package
// takes a `scope`, which role it serves (both, Main, the Executor). A change is written by the server after the boot's
// own check and applies when the supervisor's new process opens; the view says so instead of pretending it is live.

import { el } from "./transcript.js";

const SCOPE_LABELS = { both: "both", main: "main", executor: "executor" };

const APPLIED = {
  swapping: "saved; the supervisor was asked for a new process, and the change applies when it opens",
  restart: "saved; no supervisor runs this Pivot, so the change applies at the next start",
  unchanged: "already so; nothing changed",
};

/**
 * Renders the view into `box` and returns a refresh function. `api(path, init)` is the page's own fetch helper.
 */
export function mountExtensions(box, api, shown) {
  let items = [];
  let note = "";
  let error = "";
  let busy = undefined;

  async function change(id, body) {
    busy = id;
    error = "";
    note = "";
    render();
    try {
      const result = await api(`/api/entries/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      items = items.map((item) => (item.id === id ? result.entry : item));
      note = `${id}: ${APPLIED[result.applied] ?? result.applied}`;
    } catch (failure) {
      error = `${id}: ${failure.message ?? String(failure)}`;
    }
    busy = undefined;
    render();
  }

  function row(item) {
    const line = el("div", `ext-row${item.enabled ? "" : " off"}`);
    const name = el("div", "ext-name");
    name.append(el("span", "ext-id", item.id), el("span", "ext-package", item.builtin ? `${item.package} \u00b7 built in` : item.package));
    const controls = el("div", "ext-controls");
    if (item.scopes.length > 0) {
      const group = el("div", "ext-scope");
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-label", `${item.id} serves`);
      for (const scope of item.scopes) {
        const button = el("button", `ext-scope-option${item.scope === scope ? " active" : ""}`, SCOPE_LABELS[scope] ?? scope);
        button.type = "button";
        button.setAttribute("role", "radio");
        button.setAttribute("aria-checked", String(item.scope === scope));
        button.disabled = busy !== undefined || !item.enabled;
        button.addEventListener("click", () => {
          if (item.scope !== scope) void change(item.id, { scope });
        });
        group.append(button);
      }
      controls.append(group);
    }
    const toggle = el("label", "ext-toggle");
    const input = el("input");
    input.type = "checkbox";
    input.checked = item.enabled;
    input.disabled = busy !== undefined;
    input.setAttribute("aria-label", `${item.id} on`);
    input.addEventListener("change", () => void change(item.id, { enabled: input.checked }));
    toggle.append(input, el("span", "ext-switch"));
    controls.append(toggle);
    line.append(name, controls);
    return line;
  }

  function render() {
    // A request that settles after the person left the view must not draw over the conversation now in the column.
    if (!shown()) return;
    const frag = document.createDocumentFragment();
    frag.append(el("p", "ext-lead", "Each change is written to the settings file, after the same check a start runs, and applies in a new process: Main and the Executor see it once that process opens."));
    if (note) frag.append(el("p", "ext-note", note));
    if (error) frag.append(el("p", "ext-error", error));
    for (const item of items) frag.append(row(item));
    box.replaceChildren(frag);
  }

  return async function refresh() {
    try {
      items = (await api("/api/entries")).items;
      error = "";
    } catch (failure) {
      error = failure.message ?? String(failure);
    }
    render();
  };
}
