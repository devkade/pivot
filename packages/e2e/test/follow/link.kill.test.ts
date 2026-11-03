import { LINK_POINTS, runFollowPoints } from "./kill-points.ts";

runFollowPoints("SIGKILL with a link from another thread (Attached Thread)", LINK_POINTS);
