import { RETRY_POINTS, runStopPoints } from "./kill-points.ts";

runStopPoints("SIGKILL while retrying a Ticket", RETRY_POINTS);
