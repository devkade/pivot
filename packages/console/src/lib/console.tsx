// The page's one store and its actions, handed down the tree by context: every part reads them from here and none builds
// its own, so both shells, and a shell swapped for the other, share one state.

import { createContext, useContext } from "react";
import type { Actions } from "../state/actions/index.ts";
import type { Store } from "../state/store.ts";

export interface Console {
  readonly store: Store;
  readonly actions: Actions;
}

const ConsoleContext = createContext<Console | undefined>(undefined);

export const ConsoleProvider = ConsoleContext.Provider;

export function useConsole(): Console {
  const value = useContext(ConsoleContext);
  if (value === undefined) throw new Error("useConsole outside a ConsoleProvider");
  return value;
}
