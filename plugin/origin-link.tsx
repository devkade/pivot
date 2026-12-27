import type { SessionId } from "@earendil-works/pi-roam/v1";
import { useComponent, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { TranscriptEntryLink, type TranscriptEntryLinkProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { messages } from "./messages.ts";
import { Origins } from "./origin.ts";
import { Desk } from "./work.ts";

type Props = { workId: string; requestId: string };
export function OriginLink(props: Props) {
	const desk = useHeld(Desk, {}, ["snapshot"]);
	const session = desk.kind === "ready" && desk.held.data.snapshot.main;
	return session ? <Source session={session} {...props} /> : null;
}
function Source({ session, workId, requestId }: Props & { session: SessionId }) {
	const { t } = useMessages(messages);
	const Link = useComponent(TranscriptEntryLink);
	const state = useHeld(Origins, { session, workId }, ["refs"]);
	const ref = state.kind === "ready" && state.held.data.refs.find((r) => r.requestId === requestId);
	if (!ref || !Link) return null;
	return (
		<>
			<Link session={session} conversation={ref.conversation} entry={ref.entry as TranscriptEntryLinkProps["entry"]}>
				{(href) => (
					<a data-pivot-origin={requestId} href={href}>
						{t("originalRequest")} ↗
					</a>
				)}
			</Link>
			<br />
			<strong>{t("mainInterpretation")}</strong>{" "}
		</>
	);
}
