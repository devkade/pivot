// The handle a phone surface is pulled down by: a 44 px strip with the bar in it, so a finger has the target it needs
// and the gesture never has to compete with a control behind it. The strip is the surface's own way out, not a control:
// the drawer and the sheet are also closed by Back, Escape, the scrim and the button that opened them.

import type { GripHandlers } from "../lib/dismiss.ts";

export function Grip(props: GripHandlers) {
  return (
    <div className="grip flex h-11 shrink-0 cursor-grab touch-none items-center justify-center" aria-hidden="true" {...props}>
      <span className="h-1 w-9 rounded-full bg-soft" />
    </div>
  );
}
