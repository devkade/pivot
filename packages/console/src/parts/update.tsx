// Bind commands to the snapshot this tab displayed, including its checkout range or release pin.
import { useStore } from "../lib/hooks.ts";
import { updateChip } from "./update/chip.ts";
import { UpdateSlot } from "./update/view.tsx";

/** Hosts without update status leave the tab bar untouched. */
export function Update() {
  const { state, actions } = useStore("update");
  const info = state.update;
  if (info === undefined || info.kind === "none" || info.kind === "off") return null;
  const chip = updateChip(info, Date.now());
  return (
    <UpdateSlot
      chip={chip}
      open={state.updateOpen}
      onOpen={(open) => { state.updateOpen = open; }}
      commands={{
        ...(chip.check && { check: () => void actions.checkDev() }),
        ...(chip.actions.apply && { apply: () => void actions.applyUpdate(info) }),
        ...(chip.actions.restartNow && { now: () => void actions.restartUpdate("now") }),
        ...(chip.actions.restartAfterWork && { after: () => void actions.restartUpdate("after-work") }),
        ...(chip.actions.cancel && { cancel: () => void actions.cancelUpdate(chip.cancelId) }),
      }}
    />
  );
}
