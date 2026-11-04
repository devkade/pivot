import { runWatchdogPoints, WATCHDOG_POINTS } from "./kill-points.ts";

runWatchdogPoints("S7 Watchdog: one notice per stall survives SIGKILL", WATCHDOG_POINTS);
