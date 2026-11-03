import { runFollowPoints, STOPPED_POINTS } from "./kill-points.ts";

runFollowPoints("SIGKILL with a follow-up to a Stopped Ticket", STOPPED_POINTS);
