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
  // Swaps which side the sidebar and Main sit on.
  swap: "M7 7h13M16 3l4 4-4 4M17 17H4M8 13l-4 4 4 4",
  close: "M6 6l12 12M18 6L6 18",
  // A zoom step out of the diagram viewer's pill.
  minus: "M5 12h14",
  // The diagram viewer: fit the whole drawing.
  fit: "M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5",
  // Main spreads over the body, and back.
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  shrink: "M4 10h6V4M20 14h-6v6M10 10L4 4M14 14l6 6",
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
