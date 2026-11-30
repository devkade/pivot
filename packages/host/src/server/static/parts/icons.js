// Line icons drawn inline as SVG: no icon font and no request for one. Each is decorative (`aria-hidden`); the control
// that carries it is named on its own.

const PATHS = {
  // The activity bar's Ticket list.
  tickets: "M4 5h16M4 12h16M4 19h10",
  // The primary sidebar's toggle: a frame with its left column marked.
  sidebar: "M4 4h16v16H4zM9 4v16",
  // The panel's toggle: a frame with its bottom row marked.
  panel: "M4 4h16v16H4zM4 15h16",
  // Main's toggle: a frame with its right column marked.
  main: "M4 4h16v16H4zM15 4v16",
  // Swaps which side the sidebar and Main sit on.
  swap: "M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4",
  close: "M6 6l12 12M18 6L6 18",
  // Main spreads over the body, and back.
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  shrink: "M4 10h6V4M20 14h-6v6M10 10L4 4M14 14l6 6",
  // The phone's way back to the list.
  back: "M15 5l-7 7 7 7",
};

/** An `<svg>` drawing the icon `name`. */
export function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
