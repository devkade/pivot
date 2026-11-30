// The Extensions view: the settings file's extension entries, each with an on/off switch and, for an entry whose package
// takes a `scope`, which role it serves (both, Main, the Executor). A change is written by the server after the boot's
// own check and applies when the supervisor's new process opens; the view says so instead of pretending it is live.

import { el } from "./transcript.js";

const SCOPE_LABELS = { both: "둘 다", main: "Main", executor: "Executor" };

const APPLIED = {
  swapping: "저장했습니다. 감독 프로세스에 새 프로세스 시작을 요청했습니다. 새 프로세스가 시작되면 적용됩니다.",
  restart: "저장했습니다. 이 Pivot을 관리하는 감독 프로세스가 없어 다음 시작 시 적용됩니다.",
  unchanged: "이미 같은 설정이라 변경하지 않았습니다.",
};

/**
 * Renders the view into `box` and returns a refresh function. `api(path, init)` is the page's own fetch helper.
 */
export function mountExtensions(box, api) {
  let items = [];
  let note = "";
  let error = "";
  let busy;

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
    name.append(el("span", "ext-id", item.id), el("span", "ext-package", item.builtin ? `${item.package} \u00b7 내장` : item.package));
    const controls = el("div", "ext-controls");
    if (item.scopes.length > 0) {
      const group = el("div", "ext-scope");
      group.setAttribute("role", "radiogroup");
      group.setAttribute("aria-label", `${item.id} 적용 대상`);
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
    input.setAttribute("aria-label", `${item.id} 켜기`);
    input.addEventListener("change", () => void change(item.id, { enabled: input.checked }));
    toggle.append(input, el("span", "ext-switch"));
    controls.append(toggle);
    line.append(name, controls);
    return line;
  }

  function render() {
    const frag = document.createDocumentFragment();
    frag.append(el("p", "ext-lead", "시작할 때와 같은 검사를 거친 뒤 Settings 파일에 저장합니다. 새 프로세스가 시작되면 Main과 Executor에 적용됩니다."));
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
