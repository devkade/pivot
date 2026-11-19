// The Models view: Main's model and the Executor's, as the settings file holds them (issues: console model durability).
//
// These two are not one conversation's own settings but the host's: `models.main` and `models.executor` in the settings
// file, which is what every start applies. Choosing one here writes that file through the server, after the same check a
// start makes, and the running Pivot takes it at once — so a restart reads the choice back instead of reverting.
//
// Every redraw comes from the host's answer, never from what was clicked: a refused write re-reads the file and leaves
// the model that is actually there on screen, with the host's reason under it.

import { el } from "./transcript.js";

const ROLES = { main: "Main", executor: "Executor (new Tickets)" };

const APPLIED = {
  live: "saved; this Pivot took it now",
  restart: "saved; nothing is running to take it, so the next start reads it",
  unchanged: "already so; nothing written",
};

const attribution = (row) => (row.inEffect ? `from ${row.path}, in effect` : `from ${row.path}, not yet in effect`);

/**
 * Renders the view into `box` and returns a refresh function. `api(path, init)` is the page's own fetch helper.
 */
export function mountModels(box, api) {
  let roles = [];
  let catalogue = [];
  let note = "";
  let error = "";
  let busy = false;

  async function send(role, body) {
    busy = true;
    error = "";
    note = "";
    render();
    try {
      const result = await api("/api/models", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ role, ...body }),
      });
      roles = roles.map((row) => (row.role === result.row.role ? result.row : row));
      note = `${ROLES[result.row.role] ?? result.row.role}: ${APPLIED[result.applied] ?? result.applied}${result.warning === undefined ? "" : ` \u2014 ${result.warning}`}`;
    } catch (failure) {
      error = `${ROLES[role] ?? role}: ${failure.message ?? String(failure)}`;
      // A refused write changed nothing: show what the file really holds.
      await load();
    }
    busy = false;
    render();
  }

  async function load() {
    try {
      // The catalogue is the host's, not a conversation's, but its route still asks which conversation is reading: "main"
      // is the one a host-wide list is asked from.
      const [answer, agents] = await Promise.all([api("/api/models"), api("/api/agents?conversation=main")]);
      roles = answer.roles;
      catalogue = agents.catalogue?.items ?? [];
    } catch (failure) {
      error = failure.message ?? String(failure);
    }
  }

  function modelSelect(row) {
    const select = el("select", "model-select");
    select.setAttribute("aria-label", `${ROLES[row.role] ?? row.role} model`);
    select.disabled = busy;
    const byProvider = new Map();
    for (const item of catalogue) byProvider.set(item.provider, [...(byProvider.get(item.provider) ?? []), item]);
    // A model the catalogue no longer lists (its provider stopped offering it) is still what the file holds: name it,
    // so the control never shows a model that is not the one in force.
    if (!catalogue.some((item) => item.provider === row.model.provider && item.model === row.model.model)) {
      const stale = el("option", undefined, `${row.model.provider}/${row.model.model} (not offered now)`);
      stale.value = `${row.model.provider}/${row.model.model}`;
      stale.selected = true;
      select.append(stale);
    }
    for (const [provider, items] of byProvider) {
      const group = el("optgroup");
      group.label = provider;
      for (const item of items) {
        const option = el("option", undefined, `${item.model} \u00b7 ${item.contextWindow.toLocaleString()} ctx`);
        option.value = `${item.provider}/${item.model}`;
        option.selected = row.model.provider === item.provider && row.model.model === item.model;
        group.append(option);
      }
      select.append(group);
    }
    select.addEventListener("change", () => {
      const at = select.value.indexOf("/");
      if (at <= 0) return;
      void send(row.role, { model: { provider: select.value.slice(0, at), model: select.value.slice(at + 1) } });
    });
    return select;
  }

  // Only Main's: the Executor's level is its own entry's setting (`executors.builtin.thinking`), which this view does not
  // own. The list is the chosen model's own levels, and the first entry drops the key so the host's default applies.
  function levelSelect(row) {
    if (row.role !== "main") return undefined;
    const model = catalogue.find((item) => item.provider === row.model.provider && item.model === row.model.model);
    const select = el("select", "model-select");
    select.setAttribute("aria-label", "Main thinking level");
    select.disabled = busy;
    const fallback = el("option", undefined, `default level${row.thinkingLevel === undefined ? "" : ` (${row.thinkingLevel})`}`);
    fallback.value = "";
    fallback.selected = row.thinkingLevel === undefined;
    select.append(fallback);
    for (const level of model?.thinkingLevels ?? []) {
      const option = el("option", undefined, level);
      option.value = level;
      option.selected = row.thinkingLevel === level;
      select.append(option);
    }
    select.addEventListener("change", () => {
      void send("main", { model: row.model, thinkingLevel: select.value === "" ? null : select.value });
    });
    return select;
  }

  // Its own class beside `ext-row`: a role's two controls are wider than an extension's switch, so this row stacks the
  // name above them instead of squeezing both into one line (the Extensions rows keep theirs side by side).
  function row(item) {
    const line = el("div", "ext-row model-row");
    const name = el("div", "ext-name");
    name.append(el("span", "ext-id", ROLES[item.role] ?? item.role), el("span", "ext-package", attribution(item)));
    const controls = el("div", "ext-controls");
    controls.append(modelSelect(item));
    const levels = levelSelect(item);
    if (levels) controls.append(levels);
    line.append(name, controls);
    return line;
  }

  function render() {
    const frag = document.createDocumentFragment();
    frag.append(el("h2", "panel-heading", "Models"));
    frag.append(
      el(
        "p",
        "ext-lead",
        "Main's model and the Executor's are the settings file's. A change is checked the way a start checks it, then the running Pivot takes it at once \u2014 and a restart reads the same value back. Main's thinking level is the same file's one default level: Main uses it, and so does any Executor that sets none.",
      ),
    );
    if (note) frag.append(el("p", "ext-note", note));
    if (error) frag.append(el("p", "ext-error", error));
    for (const item of roles) frag.append(row(item));
    frag.append(
      el(
        "p",
        "ext-lead",
        "A Ticket that is already running keeps the model of its own period; the Executor's model here is what its next period and every new Ticket use.",
      ),
    );
    box.replaceChildren(frag);
  }

  return async function refresh() {
    await load();
    render();
  };
}
