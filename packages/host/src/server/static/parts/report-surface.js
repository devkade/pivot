// The report catalog is deliberately not a general A2UI runtime: no actions, network, or arbitrary bindings.

const CATALOG = "https://example.org/pivot/catalogs/report/v1";
const PARTS = [
  ["lead", "Lead", null], ["how", "How", "① how"], ["changed", "Changed", "② changed"],
  ["picture", "Picture", "③ picture"], ["commands", "Commands", "commands checked"],
  ["next", "Next", "④ next choices"], ["differences", "Differences", "differences from the brief"],
];

const strings = (value) => Array.isArray(value) && value.every((line) => typeof line === "string");

function validPicture(picture) {
  switch (picture?.type) {
    case "tree": case "diff": case "code": return strings(picture.lines);
    case "sequence": return strings(picture.actors) && Array.isArray(picture.messages) && picture.messages.every((message) =>
      typeof message?.from === "string" && typeof message.to === "string" && typeof message.label === "string");
    case "structure": return Array.isArray(picture.columns) && picture.columns.every(strings);
    default: return false;
  }
}

function validChoices(next) {
  return typeof next?.question === "string" && Array.isArray(next.options) && next.options.every((option) =>
    typeof option?.label === "string" && typeof option.result === "string" &&
    (option.recommended === undefined || typeof option.recommended === "boolean") && (option.preview === undefined || validPicture(option.preview)));
}

function boundToCatalog(update, value) {
  const parts = PARTS.filter(([id]) => value[id] !== undefined);
  const components = update.components;
  if (!Array.isArray(components) || components.length !== parts.length + 1) return false;
  const [root, ...nodes] = components;
  if (root?.id !== "root" || root.component !== "Column" || !Array.isArray(root.children) || root.children.length !== parts.length) return false;
  return parts.every(([id, component], i) => root.children[i] === id && nodes[i]?.id === id && nodes[i].component === component && nodes[i].value?.path === `/${id}`);
}

export function reportModel(surface) {
  const messages = surface?.messages;
  if (!Array.isArray(messages) || messages.length !== 3 || [...messages].some((msg) => msg?.version !== "v0.9")) return null;
  const [create, update, data] = [messages[0].createSurface, messages[1].updateComponents, messages[2].updateDataModel];
  if (create?.catalogId !== CATALOG || [create, update, data].some((message) => message?.surfaceId !== "report") || data.path !== "/") return null;
  const value = data.value;
  if (typeof value?.lead !== "string" || typeof value.how !== "string") return null;
  if (value.picture !== undefined && !validPicture(value.picture)) return null;
  if (value.changed !== undefined && (!strings(value.changed?.lines) || !strings(value.changed?.files))) return null;
  if (value.commands !== undefined && (!Array.isArray(value.commands) || !value.commands.every((cmd) => typeof cmd?.command === "string" && strings(cmd.output)))) return null;
  if (value.next !== undefined && !validChoices(value.next)) return null;
  if (value.differences !== undefined && typeof value.differences !== "string") return null;
  if (!boundToCatalog(update, value)) return null;
  return value;
}

function block(el, lines, diff = false) {
  const pre = el("pre", "report-data");
  for (const line of lines) {
    const mark = diff ? { "+": "add", "-": "remove", "~": "change" }[line[0]] : undefined;
    pre.append(el("span", mark ? `report-${mark}` : "", line), "\n");
  }
  return pre;
}

function drawPicture(el, picture) {
  if (picture.type === "sequence") {
    const diagram = el("div", "report-diagram");
    const actors = el("div", "report-actors");
    for (const actor of picture.actors) actors.append(el("span", "report-actor", actor));
    const steps = el("ol", "report-sequence");
    for (const { from, to, label } of picture.messages) {
      const step = el("li", "report-step");
      step.append(el("strong", "report-route", `${from} → ${to}`), el("span", "", label));
      steps.append(step);
    }
    diagram.append(actors, steps);
    return diagram;
  }
  if (picture.type === "structure") {
    const diagram = el("div", "report-structure");
    for (const column of picture.columns) {
      const group = el("ul", "report-column");
      for (const box of column) group.append(el("li", "report-actor", box));
      diagram.append(group);
    }
    return diagram;
  }
  return block(el, picture.lines, picture.type !== "code");
}

function nextChoices(el, value) {
  const choices = el("div", "report-choices");
  choices.append(el("p", "", value.question));
  for (const option of value.options) {
    const card = el("div", "report-choice");
    const title = el("p", "report-choice-title");
    title.append(el("strong", "", option.label));
    if (option.recommended) title.append(el("span", "chip chip-ready", "Recommended"));
    card.append(title, el("p", "", option.result));
    if (option.preview) card.append(drawPicture(el, option.preview));
    choices.append(card);
  }
  return choices;
}

const draw = {
  Lead: (el, value) => el("p", "report-lead", value),
  How: (el, value) => el("p", "", value),
  Changed(el, value) {
    const change = el("div", "report-changed");
    change.append(block(el, value.lines, true));
    if (value.files.length) {
      const files = el("ul", "report-files");
      for (const file of value.files) {
        const item = el("li");
        item.append(el("code", "", file));
        files.append(item);
      }
      change.append(el("p", "report-files-label", "Files to open"), files);
    }
    return change;
  },
  Picture: drawPicture,
  Commands(el, commands) {
    const output = el("div", "report-commands");
    for (const { command, output: lines } of commands) output.append(block(el, [`$ ${command}`, ...lines]));
    return output;
  },
  Next: nextChoices,
  Differences: (el, value) => el("p", "", value),
};

export function renderReportSurface(el, model, kind, preservedBody) {
  const content = el("div", "report-surface");
  for (const [id, component, title] of PARTS) {
    if (model[id] === undefined || (id === "next" && kind === "complete")) continue;
    const rendered = draw[component](el, model[id]);
    if (title === null) {
      content.append(rendered);
      if (preservedBody) content.append(preservedBody);
      continue;
    }
    const section = el("section", id === "next" ? "report-part report-next" : "report-part");
    section.append(el("h3", "", title), rendered);
    content.append(section);
  }
  return content;
}
