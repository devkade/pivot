// Line icons drawn inline as SVG: no icon font and no request for one. Each is decorative (`aria-hidden`); the control
// that carries it is named on its own.

const PATHS = {
  // The Ticket list: the phone's top bar.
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
  // A zoom step out of the diagram viewer's pill.
  minus: "M5 12h14",
  // The diagram viewer: fit the whole drawing.
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  // Main spreads over the body, and back.
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  shrink: "M4 10h6V4M20 14h-6v6M10 10L4 4M14 14l6 6",
  // The sidebar footer: the job list, settings, a new message to Main and the theme choice.
  jobs: "M5 6l5 6-5 6M12 18h7",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4M8 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4",
  compose: "M4 20h4L20 8l-3-3L5 17zM14 6l4 4",
  sun: "M12 8a4 4 0 1 0 0 8a4 4 0 1 0 0-8M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z",
  // A body tab's kind (v29p): a Report's document, and a Ticket's session.
  report: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6",
  ticket: "M6 3v12M6 15a3 3 0 1 0 0 6a3 3 0 1 0 0-6M18 3a3 3 0 1 0 0 6a3 3 0 1 0 0-6M18 9a9 9 0 0 1-9 9",
  // The location bar's back and forward.
  back: "M15 6l-6 6 6 6",
  forward: "M9 6l6 6-6 6",
} as const;

export type IconName = keyof typeof PATHS;

// Written out whole, so Tailwind sees each class name.
const SIZES = { 14: "size-[14px]", 16: "size-[16px]", 18: "size-[18px]", 22: "size-[22px]" } as const;

/** An `<svg>` drawing the icon `name`, 18 px unless the control that carries it asks for another size. */
export function Icon({ name, size = 18 }: { readonly name: IconName; readonly size?: keyof typeof SIZES }) {
  return (
    <svg viewBox="0 0 24 24" className={`icon ${SIZES[size]} flex-none fill-none stroke-current stroke-[1.6] [stroke-linecap:round] [stroke-linejoin:round]`} aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
