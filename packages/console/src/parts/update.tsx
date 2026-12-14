// Bind commands to the snapshot this tab displayed, including its checkout range or release pin.
import { useState } from "react";
import { useStore } from "../lib/hooks.ts";
import { updateChip } from "./update/chip.ts";
import { UpdateSlot } from "./update/view.tsx";

/** Hosts without update status leave the tab bar untouched. */
export function Update() {
  const { state, actions } = useStore("update");
  const [checking, setChecking] = useState(false);
  const info = state.update;
  if (info === undefined || info.kind === "none" || info.kind === "off") return null;
  const chip = updateChip(info, Date.now());
  return (
    <UpdateSlot
      chip={checking ? { ...chip, heading: "origin/dev 확인 중…" } : chip}
      open={state.updateOpen}
      onOpen={(open) => {
        if (state.updateOpen === open) return;
        state.updateOpen = open;
        if (open && chip.check && !checking) {
          setChecking(true);
          void actions.checkDev().finally(() => setChecking(false));
        }
      }}
      commands={checking ? {} : {
        ...(chip.check && { check: () => void actions.checkDev() }),
        ...(chip.actions.apply && { apply: () => void actions.applyUpdate(info) }),
        ...(chip.actions.restartNow && { now: () => void actions.restartUpdate("now") }),
        ...(chip.actions.restartAfterWork && { after: () => void actions.restartUpdate("after-work") }),
        ...(chip.actions.cancel && { cancel: () => void actions.cancelUpdate(chip.cancelId) }),
      }}
    />
  );
}
