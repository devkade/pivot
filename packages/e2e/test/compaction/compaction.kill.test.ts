import { COMPACTION_POINTS, runCompactionPoints } from "./kill-points.ts";

runCompactionPoints("S8 Main Session compaction survives SIGKILL", COMPACTION_POINTS);
