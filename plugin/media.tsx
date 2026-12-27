import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { FileShown, Files } from "@earendil-works/pi-roam/v1/files";
import { useHeld, useMessages, useRegistry } from "@earendil-works/pi-roam/v1/web";
import { type FileViewer, FileViewers, type ViewedFile, type ViewerStatus } from "@earendil-works/pi-roam/v1/web/files";
import { useMemo, useState } from "react";
import { messages } from "./messages.ts";
import s from "./shell.module.css";

export function useMediaViewer() {
	const viewers = useRegistry(FileViewers);
	return (path: string) => {
		const ext = /\.([a-z0-9]+)$/i.exec(path)?.[1]?.toLowerCase();
		if (!ext) return;
		for (const id of ["pi.files.picture", "pi.files.video"]) {
			const viewer = viewers?.get(id)?.value;
			if (viewer?.extensions.includes(ext)) return viewer;
		}
	};
}

export function Media({
	workspace,
	machine,
	path,
	viewer,
}: {
	workspace: SessionId;
	machine: MachineId;
	path: string;
	viewer: FileViewer;
}) {
	const { t } = useMessages(messages);
	const hold = useHeld(Files, { workspace, machine }, []);
	const shown = useHeld(FileShown, { workspace, machine, path }, ["entry"]);
	const files = hold.kind === "ready" ? hold.held.plain : undefined;
	const spot = shown.kind === "ready" ? shown.held.data.entry : undefined;
	const entry = spot?.kind === "found" ? spot.entry : undefined;
	const file = useMemo<ViewedFile | undefined>(() => {
		if (!files || !entry || entry.kind === "directory") return;
		const { path, name, size } = entry;
		return {
			path,
			name,
			size,
			text: async (ctx) => {
				const result = await files.read({ path }, ctx);
				return result.kind === "text" ? result.text : undefined;
			},
			url: async (lasts, ctx) => (await files.download({ path, lasts }, ctx)).url,
			page: async (ctx) => (await files.page({ path }, ctx)).url,
		};
	}, [entry, files]);
	if (hold.kind === "loading" || shown.kind === "loading") return <small>{t("loading")}</small>;
	if (!file) return <small data-pivot-unavailable="">{t("previewFailed")}</small>;
	return <Player key={entry?.modified} file={file} viewer={viewer} />;
}
function Player({ file, viewer }: { file: ViewedFile; viewer: FileViewer }) {
	const [status, update] = useState<ViewerStatus>({ kind: "loading" });
	const Viewer = viewer.component;
	if (status.kind === "failed") return <small data-pivot-unavailable="">{status.text}</small>;
	return (
		<div className={s.media} data-pivot-media={viewer.viewer}>
			<Viewer file={file} onStatus={update} />
		</div>
	);
}
