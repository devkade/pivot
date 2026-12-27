import { defineFacet, PI_WORKSPACE, RolePlaces, type SessionId, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	type AppProps,
	appView,
	ChatBubbleIcon,
	createPortal,
	ErrorLine,
	homePath,
	navigate,
	pageHold,
	useAction,
	useComponent,
	useHeld,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";

import { useRoute } from "@earendil-works/pi-roam/v1/web/kit";

import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import {
	entryRenderer,
	SessionComposer,
	type SessionComposerHandle,
	Transcript,
	TranscriptDock,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { type ReactNode, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pivot } from "./contract.ts";
import { messages } from "./messages.ts";
import { navigation, type Screen } from "./navigation.ts";
import styles from "./pivot.module.css";
import { Shell } from "./shell.tsx";
import { type Action, Desk, Notice } from "./work.ts";
export default defineFacet((_host, self) => {
	pageHold(self, Launcher);
	entryRenderer(self, Notice, ({ entry: { data } }) => {
		const { t } = useMessages(messages);
		const destination = data.kind === "result" ? "library" : "inbox";
		return (
			<a className={styles.notice} data-pivot-notice="" href={homePath([destination, data.work, data.entry], Pivot)}>
				<strong>
					{t(data.kind)} · {data.title} ↗
				</strong>
				<span>{data.summary}</span>
			</a>
		);
	});
	self.contribute(Translations, messages.translations);
	appView(self, {
		id: Pivot,
		title: messages.message("title"),
		icon: ChatBubbleIcon,
		component: App,
		route: navigation,
		extendIntoTitleBar: true,
	});
});
const query = {
	under: PI_WORKSPACE,
	kind: Project.name,
	containers: false,
	makes: SessionWorkspace.name,
	activity: false,
};
function App({ route }: AppProps<Screen>) {
	const { t } = useMessages(messages);
	const desk = useHeld(Desk, {}, ["snapshot"]);
	const projects = useHeld(RolePlaces, query, ["list"]);
	const held = desk.kind === "ready" ? desk.held : undefined;
	const { run, pending, error } = useAction(held);
	const started = useRef(false);
	useEffect(() => {
		if (!held || started.current) return;
		started.current = true;
		void run((ctx) => held.plain.act({ op: "start", requestId: crypto.randomUUID() }, ctx));
	}, [held, run]);
	if (!held) return <p>{desk.kind === "loading" ? t("loading") : t("error")}</p>;
	const state = held.data.snapshot;
	const main = state.main;
	async function act(input: Omit<Action, "requestId">) {
		if (!held) return;
		const requestId = crypto.randomUUID();
		const result = await run((ctx) => held.plain.act({ ...input, requestId }, ctx));
		return result.kind === "done" ? requestId : undefined;
	}
	if (!main)
		return (
			<div className={styles.start}>
				<p>{error ? t("missing") : t("loading")}</p>
				<ErrorLine text={error} />
				{error && (
					<button type="button" disabled={pending} onClick={() => act({ op: "start" })}>
						{t("retry")}
					</button>
				)}
			</div>
		);
	return (
		<Shell
			key={main}
			route={route}
			mainSession={main}
			works={state.works}
			projects={projects.kind === "ready" ? projects.held.data.list.rows : []}
			projectNotice={projects.kind === "ready" ? "" : projects.kind === "loading" ? t("loading") : t("projectError")}
			act={act}
			pending={pending}
			error={error}
			chat={(ref, toolbar) => <Chat session={main} composer={ref} toolbar={toolbar} />}
		/>
	);
}
function Chat({
	session,
	composer,
	toolbar,
}: {
	session: SessionId;
	composer: Ref<SessionComposerHandle>;
	toolbar: ReactNode;
}) {
	const { t } = useMessages(messages);
	const current = useMainConversation(session);

	const Feed = useComponent(Transcript),
		Composer = useComponent(SessionComposer),
		Dock = useComponent(TranscriptDock);
	return (
		<section data-pivot-main={session} className={toolbar ? styles.docked : styles.chat}>
			{current.kind === "ready" && Feed && Composer && Dock ? (
				<>
					{!toolbar && (
						<div className={styles.feed}>
							<Feed session={session} conversation={current.main} />
						</div>
					)}
					<Dock>
						{toolbar}
						<Composer ref={composer} session={session} conversation={current.main} />
					</Dock>
				</>
			) : (
				<p>{current.kind === "loading" ? "…" : t("missing")}</p>
			)}
		</section>
	);
}
// Home 1.10 uses only the first HomeParts tile beside Coding (the tour). Mount in
// the returning user's grid without replacing the tour or changing the first-run map.
function Launcher() {
	const route = useRoute();
	const home = route.kind === "home" && (!route.app || route.app.app === HomeApp);
	const [grid, setGrid] = useState<HTMLElement | null>(null);
	useLayoutEffect(() => {
		if (!home) return;
		const find = () => document.querySelector('[data-home-back] [data-app-tile="coding"]')?.parentElement ?? null;
		let target = find();
		setGrid(target);
		const watch = new MutationObserver(() => {
			const next = find();
			if (next !== target) {
				target = next;
				setGrid(next);
			}
		});
		watch.observe(document.body, { childList: true, subtree: true });
		return () => watch.disconnect();
	}, [home]);
	if (!home || !grid) return null;
	return createPortal(
		<button type="button" data-pivot-launch="" className={styles.tile} onClick={() => navigate(homePath([], Pivot))}>
			<span aria-hidden="true" className={styles.glyph}>
				{pixels.map(({ gridArea, background }) => (
					<i key={gridArea} style={{ gridArea, background }} />
				))}
			</span>
			<span>Pivot</span>
		</button>,
		grid,
	);
}

const pixels = ["22230", "20003", "41110", "40000", "40000"].flatMap((row, y) =>
	Array.from(row, (color, x) => ({
		gridArea: `${y + 1}/${x + 1}`,
		background: color === "0" ? "transparent" : `var(--semantic-color-logo-symbol-${color})`,
	})),
);
