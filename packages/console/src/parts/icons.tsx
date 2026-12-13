// Line icons drawn inline as SVG: no icon font and no request for one. Each is decorative (`aria-hidden`); the control
// that carries it is named on its own.

const PATHS = {
  // The Ticket list: the phone's top bar.
  bell: "M18 9a6 6 0 0 0-12 0c0 6-2 6-2 8h16c0-2-2-2-2-8M10 20a2.5 2.5 0 0 0 4 0M12 2v1",
  browser: "M3 5h18v14H3zM3 9h18M6 7h.1M9 7h.1",
  monitor: "M3 4h18v12H3zM12 16v4M8 20h8",
  tickets: "M4 5h16M4 12h16M4 19h10",
  // The Inbox workspace: a box with its letter slot.
  inbox: "M4 4h16v16H4zM4 13h4l2 3h4l2-3h4",
  // Making something: a new Workspace, a new Tab.
  plus: "M12 5v14M5 12h14",
  // The Workspace sidebar's toggle: a frame with its left column marked.
  sidebar: "M4 4h16v16H4zM9 4v16",
  // The panel's toggle: a frame with its bottom row marked.
  panel: "M4 4h16v16H4zM4 15h16",
  // Main's toggle: a frame with its right column marked.
  main: "M4 4h16v16H4zM15 4v16",
  close: "M6 6l12 12M18 6L6 18",
  pin: "M9 3h6l-1 7 4 4H6l4-4zM12 14v7",
  // A zoom step out of the diagram viewer's pill.
  minus: "M5 12h14",
  // The diagram viewer: fit the whole drawing.
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  // A diagram's own source: angle brackets around a slash, the `</>` a reader knows.
  code: "M16 18l6-6-6-6M8 6l-6 6 6 6M14.5 4l-5 16",
  // Main spreads over the body, and back.
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  shrink: "M4 10h6V4M20 14h-6v6M10 10L4 4M14 14l6 6",
  // The sidebar footer: the job list, settings, a new message to Main and the theme choice.
  jobs: "M5 6l5 6-5 6M12 18h7",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4M8 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4",
  compose: "M4 20h4L20 8l-3-3L5 17zM14 6l4 4",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  // A body tab's kind (v29p): a Report's document, a Ticket's session, and Main.
  report: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M8 13h8M8 17h6",
  ticket: "M6 3v12M18 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6M18 9a9 9 0 0 1-9 9",
  message: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  // v29p's sidebar heads: the Inbox, the Ticket list, and a sidebar's fold.
  tray: "M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  fold: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM9 3v18",
  maximize: "M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7",
  // The location bar's back and forward, 확인함's check, the composer's send and a gate's warning.
  back: "M15 18l-6-6 6-6",
  forward: "M9 18l6-6-6-6",
  check: "M20 6L9 17l-5-5",
  "arrow-up": "M5 12l7-7 7 7M12 19V5",
  warn: "M21.7 18l-8-14a2 2 0 0 0-3.4 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.7-3zM12 9v4M12 17h.01",
  // A waiting message's own mode: queue waits for the turn to end (a clock), steer joins it at its tool boundary (an arrow
  // bending into a line).
  clock: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 7v5l3.5 2",
  steer: "M4 4v6a5 5 0 0 0 5 5h11M16 11l4 4-4 4",
} as const;

export type IconName = keyof typeof PATHS;

// Written out whole, so Tailwind sees each class name.
const SIZES = { 14: "size-[14px]", 16: "size-[16px]", 18: "size-[18px]", 22: "size-[22px]" } as const;

/** An `<svg>` drawing the icon `name`, 18 px unless the control that carries it asks for another size. */
export function Icon({ name, size = 18 }: { readonly name: IconName; readonly size?: keyof typeof SIZES }) {
  return (
    <svg viewBox="0 0 24 24" className={`icon ${SIZES[size]} flex-none fill-none stroke-current stroke-[1.75] [stroke-linecap:round] [stroke-linejoin:round]`} aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
