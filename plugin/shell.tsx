import { imageLinks, Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Drawer, IconButton } from "@earendil-works/elanor-react";
import type { RolePlaceRow, SessionId, ThingId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { arr, num, pathSegments, resolvedPath, str } from "@earendil-works/pi-roam/v1";
import { CodingApp } from "@earendil-works/pi-roam/v1/coding";
import { HomeApp } from "@earendil-works/pi-roam/v1/home";
import type { SessionSummary } from "@earendil-works/pi-roam/v1/sessions";
import {
	ChatBubbleIcon,
	DockToRightIcon,
	ErrorLine,
	FolderIcon,
	HostedView,
	homePath,
	InboxIcon,
	KeepIcon,
	MenuBookIcon,
	MenuIcon,
	PiMark,
	plugin,
	SearchIcon,
	useLinks,
	useMessages,
	useNarrowViewport,
	usePageSlot,
	useWorkspace,
	type ViewRoute,
} from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { FilePane } from "@earendil-works/pi-roam/v1/web/files";
import { useNearestDefaults, useSessionAgent } from "@earendil-works/pi-roam/v1/web/sessions";
import type { SessionComposerHandle } from "@earendil-works/pi-roam/v1/web/transcript";
import { ChangesPaneToken } from "@earendil-works/pi-roam/v1/web/vcs";
import { type ReactNode, type Ref, useLayoutEffect, useRef, useState } from "react";
import { Media, useMediaViewer } from "./media.tsx";
import { messages } from "./messages.ts";
import type { Page, Screen } from "./navigation.ts";
import { OriginLink } from "./origin-link.tsx";
import { comparisonScale, flowSteps, inboxRows, type Report, reportsOf } from "./reports.ts";
import s from "./shell.module.css";
import type { Action, Artifact, Entry, Work } from "./work.ts";

const ui = plugin("kd.pivot");
const pinsSlot = ui.pageSlot<string[]>("pins", { initial: [], stored: { version: 1, schema: arr(str()) } });
const recentSlot = ui.pageSlot<string[]>("recent", { initial: [], stored: { version: 1, schema: arr(str()) } });
const defaultInboxShare = 30;
const inboxShareSlot = ui.pageSlot<number>("inbox-share", {
	initial: defaultInboxShare,
	stored: { version: 1, schema: num() },
});
const icons = {
	main: ChatBubbleIcon,
	inbox: InboxIcon,
	work: FolderIcon,
	library: MenuBookIcon,
	search: SearchIcon,
	pin: KeepIcon,
};
function Icon({ name }: { name: keyof typeof icons }) {
	const Glyph = icons[name];
	return <Glyph />;
}
type Item = {
	id: string;
	title: string;
	sub: string;
	caption?: string;
	state: string;
	work: Work;
	entry?: Entry;
	artifact?: Artifact;
	report?: Report;
	parent?: Report;
	unread: boolean;
	waiting: boolean;
};
type Act = (input: Omit<Action, "requestId">) => Promise<string | undefined>;
type Props = {
	mainSession: SessionId;
	route: ViewRoute<Screen>;
	works: readonly Work[];
	projects: readonly RolePlaceRow[];
	projectNotice: string;
	act: Act;
	pending: boolean;
	error: string | undefined;
	chat: (ref: Ref<SessionComposerHandle>, toolbar: ReactNode) => ReactNode;
};
// Executor call IDs are local to a work. Keep the pair in routes, pins and form keys.
function itemKey(work: string, entry?: string) {
	return JSON.stringify([work, entry]);
}
function rank(row: Item) {
	return row.waiting ? 0 : row.unread ? 1 : ["running", "created"].includes(row.work.status) ? 2 : 3;
}
function destination(row: Item): Page {
	return !row.entry ? "work" : row.artifact || row.entry.kind === "result" ? "library" : "inbox";
}
function useSessionActivity(id: SessionId) {
	const session = useWorkspace(id, ["activity"]);
	return session.kind === "ready" ? (session.held.data.activity.summary as SessionSummary | null) : null;
}
function isBusy(activity: SessionSummary | null) {
	return activity?.run === "busy" || (activity?.busy ?? 0) > 0;
}
function RunningExecutor({ session, title, open }: { session: SessionId; title: string; open: () => void }) {
	const activity = useSessionActivity(session);
	if (!isBusy(activity)) return null;
	return (
		<button type="button" data-pivot-running={session} title={title} onClick={open}>
			<span>{title}</span>
		</button>
	);
}
export function Shell({ mainSession, route, works, projects, projectNotice, act, pending, error, chat }: Props) {
	const { t } = useMessages(messages);
	const { page } = route.value;
	const mainActivity = useSessionActivity(mainSession);
	const mainFailure = mainActivity?.run === "failed";
	const detail = useRef<HTMLElement>(null);
	const item = route.value.item && itemKey(route.value.item, route.value.entry);
	const narrow = useNarrowViewport();
	const [drawer, openDrawer] = useState(false),
		[collapsed, collapse] = useState(false),
		[query, search] = useState(""),
		[filter, select] = useState<Work["status"] | "">(""),
		[creating, create] = useState(false);
	const [pins, pin] = usePageSlot(pinsSlot, "desk"),
		[history, remember] = usePageSlot(recentSlot, "desk");
	const composer = useRef<SessionComposerHandle>(null);
	const [projectFilter, filterProject] = useState("");
	const all: Item[] = [];
	for (const work of [...works].reverse()) {
		const { reports, attached } = reportsOf(work);
		const project = work.project
			? projects.find((p) => p.workspace === work.project)?.name || work.project
			: t("scratch");
		all.push({
			id: itemKey(work.id),
			title: work.title,
			sub: project,
			state: t(work.status),
			work,
			waiting: !!work.pending,
			unread: !!work.unread.length,
		});
		for (const entry of [...work.entries].reverse()) {
			const unread = work.unread.includes(entry.id),
				waiting = work.pending === entry.id;
			if (!unread && !waiting && !["result", "artifact", "failure", "question", "blocked"].includes(entry.kind))
				continue;
			const artifact = work.artifacts.find((a) => a.id === entry.id);
			const report = reports.find((r) => r.result.id === entry.id);
			const title = artifact?.title || (report ? `${work.title} · ${t("result")} ${report.number}` : entry.text);
			const parent = attached.get(entry.id);
			all.push({
				id: itemKey(work.id, entry.id),
				title,
				sub: report ? project : `${work.title} · ${project}`,
				...(report
					? {
							caption: `${new Date(entry.at).toLocaleDateString()} · ${entry.text
								.slice(0, 90)
								.replace(/\[\[([^[\]\n]{1,32})\]\]/g, "$1")
								.replaceAll("**", "")}`,
						}
					: {}),
				...(report ? { report } : {}),
				...(parent ? { parent } : {}),
				state: waiting ? t("waiting") : artifact ? t(artifact.kind) : t(entry.kind),
				work,
				entry,
				artifact,
				unread: unread || !!report?.assets.some((a) => work.unread.includes(a.id)),
				waiting,
			});
		}
	}
	const updates = all.filter((r) => r.entry && !r.parent && (r.waiting || r.unread));
	const inboxCounts = new Map<string, number>();
	for (const update of updates) inboxCounts.set(update.work.id, (inboxCounts.get(update.work.id) ?? 0) + 1);
	const inbox = inboxRows(updates);
	const work = all.filter((r) => !r.entry);
	const scoped =
		page === "inbox"
			? inbox
			: page === "work"
				? work
				: page === "library"
					? all.filter((r) => destination(r) === "library" && !r.parent)
					: all;
	const current = all.find((r) => r.id === item);
	const splitReport = page === "inbox" && !narrow && !!current?.report;
	const term = query.trim().toLowerCase();
	const shown = scoped.filter((r) => {
		if ((page === "work" || page === "library") && projectFilter && projectFilter !== (r.work.project || "scratch"))
			return false;
		if (page === "work") return !filter || filter === r.work.status;
		if (!term || page === "inbox") return true;
		const text = r.entry
			? [
					r.entry.text,
					r.entry.evidence,
					...(r.entry.details
						? Object.values(r.entry.details).flatMap((v) => (typeof v === "string" ? v : JSON.stringify(v)))
						: []),
					r.artifact?.ref,
					r.artifact?.summary,
					...(r.report?.assets.flatMap((a) => [a.title, a.summary, a.ref]) ?? []),
				]
			: [r.work.objective, ...r.work.entries.map((e) => e.text)];
		return [r.title, r.sub, r.state, ...text].join(" ").toLowerCase().includes(term);
	});
	const latest = (r: Item) => r.entry?.at ?? r.work.entries.at(-1)?.at ?? "";
	shown.sort(
		(a, b) =>
			(page === "work" || page === "inbox"
				? rank(a) - rank(b)
				: Number(pins.includes(b.id)) - Number(pins.includes(a.id))) || latest(b).localeCompare(latest(a)),
	);
	function go(next: Page, workId?: string, entry?: string) {
		openDrawer(false);
		create(false);
		if (next !== page) {
			search("");
			select("");
			filterProject("");
		}
		route.go({ page: next, ...(workId ? { item: workId } : {}), ...(entry ? { entry } : {}) });
		const id = workId && itemKey(workId, entry);
		if (id) remember((old) => [id, ...old.filter((v) => v !== id)].slice(0, 5));
	}
	function insertContext(r: Item) {
		const context = [
			`[Pivot · ${r.work.title} · ${r.work.id}] ${r.state}`,
			r.entry ? `${r.title} (${r.entry.id})` : r.work.objective,
			r.entry?.text !== r.title ? r.entry?.text : "",
			r.entry?.evidence,
			r.entry?.details?.context,
			...(r.entry?.details?.findings ?? []),
			r.artifact?.ref,
			...(r.report?.assets.map((a) => `${a.title} · ${a.ref}`) ?? []),
		]
			.filter(Boolean)
			.join("\n");
		composer.current?.insert(`${context}\n`);
	}
	const menu = (["search", "main", "inbox", "work", "library"] as Page[]).map((k) => (
		<button
			type="button"
			key={k}
			data-pivot-nav={k}
			aria-current={page === k ? "page" : undefined}
			title={t(k)}
			aria-label={t(k)}
			onClick={() => go(k)}
		>
			<Icon name={k} />
			<span>{t(k)}</span>
			{k === "inbox" && inbox.length > 0 && <b>{inbox.length}</b>}
		</button>
	));
	const shortcut = (r: Item) => (
		<button type="button" key={r.id} onClick={() => go(destination(r), r.work.id, r.entry?.id)}>
			<span>{r.title}</span>
		</button>
	);
	const rail = (
		<aside className={s.rail} data-mini={collapsed && !narrow}>
			<nav>{menu}</nav>
			<div className={s.shortcuts}>
				<section className={s.running}>
					<small>{t("runningSessions")}</small>
					{isBusy(mainActivity) && (
						<button type="button" data-pivot-running={mainSession} onClick={() => go("main")}>
							<span>{t("main")}</span>
						</button>
					)}
					{work.map(
						({ work: w }) =>
							w.status === "running" &&
							w.executor && (
								<RunningExecutor
									key={w.id}
									session={w.executor}
									title={w.title}
									open={() => go("work", w.id)}
								/>
							),
					)}
				</section>
				{all.some((r) => pins.includes(r.id)) && (
					<>
						<small>{t("pinned")}</small>
						{all.filter((r) => pins.includes(r.id)).map(shortcut)}
					</>
				)}
				{history.some((id) => all.some((r) => r.id === id)) && <small>{t("recent")}</small>}
				{history
					.map((id) => all.find((r) => r.id === id))
					.filter((r): r is Item => !!r)
					.map(shortcut)}
			</div>
			<footer className={s.foot}>
				<a href={homePath([], HomeApp)} aria-label={t("home")}>
					<PiMark size={20} />
				</a>
				{!narrow && (
					<IconButton
						hierarchy="tertiary"
						density="compact"
						aria-label={collapsed ? t("expand") : t("collapse")}
						onClick={() => collapse(!collapsed)}
					>
						<DockToRightIcon />
					</IconButton>
				)}
			</footer>
		</aside>
	);
	return (
		<div className={s.shell} data-pivot-page={page}>
			{narrow ? (
				<>
					<TitleBarItem id="kd.pivot.menu">
						<IconButton
							hierarchy="tertiary"
							data-pivot-menu=""
							aria-label={t("menu")}
							onClick={() => openDrawer(true)}
						>
							<MenuIcon />
						</IconButton>
					</TitleBarItem>
					<Drawer.Root open={drawer} onOpenChange={openDrawer} swipeDirection="left">
						<Drawer.Portal>
							<Drawer.Backdrop />
							<Drawer.Viewport>
								<Drawer.Popup className={s.drawer}>
									<Drawer.Title className={s.drawerTitle}>Pivot</Drawer.Title>
									{rail}
								</Drawer.Popup>
							</Drawer.Viewport>
						</Drawer.Portal>
					</Drawer.Root>
				</>
			) : (
				rail
			)}
			<div className={s.body}>
				<div className={s.bar}>
					<strong>{t(page)}</strong>
					<span>Pivot</span>
					{page === "work" && (
						<Button data-pivot-new="" hierarchy="secondary" density="compact" onClick={() => create(true)}>
							{t("newWork")}
						</Button>
					)}
				</div>
				{mainFailure && (
					<div role="alert" className={s.notice}>
						{t("mainFailed")}
						<button type="button" onClick={() => go("main")}>
							{t("main")}
						</button>
						<button type="button" onClick={() => go("work")}>
							{t("work")}
						</button>
					</div>
				)}
				{error && (
					<div className={s.notice} role="alert">
						<ErrorLine text={error} />
					</div>
				)}
				{page !== "main" && (
					<div className={s.layout} data-pivot-split={splitReport || undefined}>
						{!(narrow && (item || creating)) && (
							<div className={s.list}>
								<h1>
									{t(
										page === "inbox"
											? "news"
											: page === "work"
												? "tasks"
												: page === "library"
													? "outputs"
													: "search",
									)}
								</h1>
								{(page === "work" || page === "library") && (
									<select
										data-pivot-filter=""
										className={s.projectSelect}
										aria-label={t("project")}
										value={projectFilter}
										onChange={(e) => filterProject(e.target.value)}
									>
										<option value="">{t("allProjects")}</option>
										<option value="scratch">{t("scratch")}</option>
										{projects.map((p) => (
											<option key={p.workspace} value={p.workspace}>
												{p.name}
											</option>
										))}
									</select>
								)}
								{(page === "library" || page === "search") && (
									<input
										data-pivot-search=""
										aria-label={t("search")}
										placeholder={t(page === "library" ? "libraryHint" : "searchHint")}
										type="search"
										value={query}
										onChange={(e) => search(e.target.value)}
									/>
								)}
								{page === "work" && (
									<div className={s.filters}>
										{[...new Set(["" as const, ...work.map((r) => r.work.status), filter])].map((f) => (
											<button key={f} type="button" aria-pressed={filter === f} onClick={() => select(f)}>
												{t(f || "all")}
											</button>
										))}
									</div>
								)}
								{shown.map((r) => (
									<button
										type="button"
										key={r.id}
										data-pivot-item={r.entry?.id ?? r.work.id}
										data-pivot-work={r.work.id}
										data-pivot-kind={r.entry?.kind ?? "work"}
										data-pivot-unread={r.unread}
										className={s.row}
										aria-pressed={!creating && r.id === item}
										onClick={() => go(page, r.work.id, r.entry?.id)}
									>
										<Icon name={destination(r)} />
										<span>
											<strong>{r.title}</strong>
											<small>
												{r.caption ?? r.sub}
												{pins.includes(r.id) ? ` · ${t("pinned")}` : ""}
											</small>
										</span>
										<em data-hot={r.waiting || r.unread}>
											{page === "inbox" && (inboxCounts.get(r.work.id) ?? 0) > 1
												? `${inboxCounts.get(r.work.id)} · `
												: r.unread && "• "}
											{r.state}
										</em>
									</button>
								))}
								{!shown.length && (
									<div className={s.empty}>
										{t(
											term || filter
												? "noMatch"
												: page === "work"
													? "emptyWork"
													: page === "inbox"
														? "emptyInbox"
														: page === "library"
															? "emptyLibrary"
															: "noMatch",
										)}
									</div>
								)}
							</div>
						)}
						{splitReport && <InboxDivider />}
						{creating && page === "work" ? (
							<NewWork
								projects={projects}
								projectNotice={projectNotice}
								pending={pending}
								act={act}
								close={() => create(false)}
								open={(id) => {
									select("");
									filterProject("");
									go("work", id);
								}}
							/>
						) : (
							item && (
								<section
									className={s.detail}
									key={`${page}:${item}`}
									ref={detail}
									data-pivot-detail={route.value.entry ?? route.value.item}
								>
									<div className={s.actions}>
										<button data-pivot-back="" type="button" onClick={() => go(page)}>
											← {t("back")}
										</button>
										{current && (
											<button
												type="button"
												onClick={() =>
													pin((old) =>
														old.includes(item) ? old.filter((x) => x !== item) : [...old, item],
													)
												}
											>
												<Icon name="pin" />
												{t(pins.includes(item) ? "unpin" : "pin")}
											</button>
										)}
										{current?.entry && current.unread && (
											<button
												type="button"
												className={s.markRead}
												data-pivot-read=""
												disabled={pending}
												onClick={async () => {
													const origin = detail.current;
													const saved = await act({
														op: "read",
														id: current.work.id,
														question: current.entry?.id,
													});
													if (saved && origin && origin === detail.current) go(page);
												}}
											>
												{t("read")}
											</button>
										)}
									</div>
									{current ? (
										<>
											<small>
												{current.sub} · {current.state}
												{current.entry && ` · ${t(current.unread ? "unread" : "seen")}`}
											</small>
											<h2>{current.title}</h2>
											{page === "inbox" && (inboxCounts.get(current.work.id) ?? 0) > 1 && (
												<details className={s.proof}>
													<summary>
														{t("otherUpdates")} ·{" "}
														{(inboxCounts.get(current.work.id) ?? 0) - Number(updates.includes(current))}
													</summary>
													{updates
														.filter((r) => r.work === current.work && r !== current)
														.map((r) => (
															<button
																className={s.choice}
																type="button"
																key={r.id}
																onClick={() => go("inbox", r.work.id, r.entry?.id)}
															>
																{r.title}
															</button>
														))}
												</details>
											)}
											<Inspector row={current} act={act} pending={pending} go={go} />
										</>
									) : (
										<p>{t("unavailable")}</p>
									)}
								</section>
							)
						)}
					</div>
				)}
				{chat(
					composer,
					page === "main" ? null : (
						<div className={s.mainBar}>
							{page !== "inbox" && (
								<button type="button" onClick={() => go("main")}>
									<Icon name="main" /> {t("main")}
								</button>
							)}
							{current && !creating && (
								<button type="button" data-pivot-insert="" onClick={() => insertContext(current)}>
									{t("insert")}
								</button>
							)}
						</div>
					),
				)}
			</div>
		</div>
	);
}
function InboxDivider() {
	const { t } = useMessages(messages);
	const [saved, save] = usePageSlot(inboxShareSlot, "desk");
	const divider = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	const offset = useRef(0);
	const [preview, setPreview] = useState<number | null>(null);
	useLayoutEffect(() => {
		const layout = divider.current?.parentElement;
		if (!layout) return;
		const measure = () => setWidth(layout.clientWidth);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(layout);
		return () => observer.disconnect();
	}, []);
	// Leave enough room for both columns when the navigation rail is expanded.
	const min = width ? Math.min(40, Math.ceil((190 / width) * 100)) : 0;
	const max = width ? Math.max(45, Math.floor(100 - (300 / width) * 100)) : 100;
	const clamp = (value: number) => Math.min(max, Math.max(min, value));
	const share = clamp(preview ?? saved);
	const at = (x: number) => clamp(Math.round(((x - offset.current) * 1000) / width) / 10);
	useLayoutEffect(() => {
		const layout = divider.current?.parentElement;
		layout?.style.setProperty("--inbox-share", `${share}%`);
		return () => {
			layout?.style.removeProperty("--inbox-share");
		};
	}, [share]);
	return (
		// biome-ignore lint/a11y/useSemanticElements: a keyboard-adjustable splitter needs a focusable separator.
		<div
			ref={divider}
			className={s.divider}
			data-pivot-divider=""
			role="separator"
			tabIndex={0}
			aria-label={t("resizeInbox")}
			title={t("resizeInbox")}
			aria-orientation="vertical"
			aria-valuemin={min}
			aria-valuemax={max}
			aria-valuenow={share}
			onPointerDown={(e) => {
				if (!width || !e.isPrimary || e.button !== 0) return;
				e.preventDefault();
				e.currentTarget.setPointerCapture(e.pointerId);
				offset.current = e.clientX - (width * share) / 100;
			}}
			onPointerMove={(e) => {
				if (e.currentTarget.hasPointerCapture(e.pointerId)) setPreview(at(e.clientX));
			}}
			onPointerUp={(e) => {
				if (e.currentTarget.hasPointerCapture(e.pointerId)) save(at(e.clientX));
				setPreview(null);
			}}
			onLostPointerCapture={() => setPreview(null)}
			onDoubleClick={() => save(defaultInboxShare)}
			onKeyDown={(e) => {
				const value = {
					ArrowLeft: share - 2,
					ArrowRight: share + 2,
					Home: min,
					End: max,
					Enter: defaultInboxShare,
				}[e.key];
				if (value === undefined) return;
				e.preventDefault();
				save(e.key === "Enter" ? defaultInboxShare : clamp(Math.round(value * 10) / 10));
			}}
		/>
	);
}
function ProjectFolder({ workspace }: { workspace: WorkspaceId }) {
	const d = useNearestDefaults(workspace);
	const { t } = useMessages(messages);
	const choice = d.kind === "ready" ? d.defaults?.location : undefined;
	return (
		<small data-pivot-folder="">
			{t("folder")} ·{" "}
			{choice?.kind === "folder" ? choice.location.folder : d.kind === "loading" ? t("loading") : t("scratch")}
		</small>
	);
}
function ExecutorFolder({ session }: { session: SessionId }) {
	const agent = useSessionAgent(session, ["location"]);
	const { t } = useMessages(messages);
	const location = agent.kind === "ready" ? agent.held.data.location : null;
	return location ? (
		<p data-pivot-folder="">
			{t("folder")} · <code>{location.folder}</code>
		</p>
	) : null;
}
function NewWork({
	projects,
	projectNotice,
	pending,
	act,
	close,
	open,
}: Pick<Props, "projects" | "projectNotice" | "pending" | "act"> & { close: () => void; open: (id: string) => void }) {
	const { t } = useMessages(messages);
	const [title, name] = useState(""),
		[text, objective] = useState(""),
		[project, choose] = useState("");
	return (
		<section className={s.detail}>
			<h2>{t("newWork")}</h2>
			<form
				onSubmit={async (e) => {
					e.preventDefault();
					const id = await act({ op: "delegate", title: title.trim(), text: text.trim(), project });
					if (id) open(id);
				}}
			>
				<label>
					{t("name")}
					<input data-pivot-title="" required value={title} onChange={(e) => name(e.target.value)} />
				</label>
				<label>
					{t("objective")}
					<textarea
						data-pivot-objective=""
						rows={5}
						required
						value={text}
						onChange={(e) => objective(e.target.value)}
					/>
				</label>
				<label>
					{t("project")}
					<select data-pivot-project="" value={project} onChange={(e) => choose(e.target.value)}>
						<option value="">{t("scratch")}</option>
						{projects.map((p) => (
							<option key={p.workspace} value={p.workspace}>
								{p.name || p.workspace}
							</option>
						))}
					</select>
				</label>
				{project && <ProjectFolder workspace={project as WorkspaceId} />}
				{projectNotice && <small>{projectNotice}</small>}
				<div className={s.actions}>
					<button type="button" onClick={close}>
						{t("cancel")}
					</button>
					<Button
						className={s.primary}
						hierarchy="primary"
						type="submit"
						data-pivot-create=""
						disabled={
							pending ||
							!text.trim() ||
							!title.trim() ||
							(!!project && !projects.some((p) => p.workspace === project))
						}
					>
						{t("create")}
					</Button>
				</div>
			</form>
		</section>
	);
}
type Controls = Pick<Props, "act" | "pending">;
// Emphasis paints the same Markdown regions as a transcript answer, leaving code literal.
function ReportText({ text }: { text: string }) {
	return (
		<div data-transcript-answer="final" className={s.reportText}>
			<div data-transcript-markdown="">
				<Markdown text={text} components={imageLinks} breaks />
			</div>
		</div>
	);
}
function Inspector({
	row,
	act,
	pending,
	go,
}: Controls & { row: Item; go: (page: Page, id: string, entry?: string) => void }) {
	const { t } = useMessages(messages);
	const { work, entry, artifact, report, parent } = row;
	const viewer = useMediaViewer();
	const lead = report?.assets.find((a) => a.kind === "widget" || (a.kind === "file" && viewer(a.ref)));
	const scale = report && comparisonScale(entry?.details?.comparison);
	const steps = report && flowSteps(entry?.details?.context);

	const question = work.entries.find((e) => e.id === work.pending);
	const active = ["created", "running", "waiting"].includes(work.status);
	const reply =
		entry && !row.waiting && (entry.kind === "question" || entry.kind === "blocked")
			? work.entries.slice(work.entries.indexOf(entry) + 1).find((e) => e.kind === "answer" || e.kind === "stop")
			: undefined;
	if (entry)
		return (
			<>
				<small>
					<time dateTime={entry.at}>{new Date(entry.at).toLocaleString()}</time>
				</small>
				{(artifact || entry.kind === "result") && (
					<div className={s.figure} data-pivot-summary="">
						<small>{t("summary")}</small>
						<ReportText text={artifact?.summary || entry.text} />
					</div>
				)}
				{(entry.kind === "question" || entry.kind === "blocked") && (
					<details className={s.proof} open={!entry.details?.context && work.objective.length < 180}>
						<summary>{t("objective")}</summary>
						<span>{work.objective}</span>
					</details>
				)}
				{lead && <Asset work={work} artifact={lead} inline featured />}
				{steps ? (
					<section data-pivot-flow="">
						<small>{t("flow")}</small>
						<ol className={s.flow}>
							{steps.map((step, i) => (
								<li key={`${i}-${step}`}>
									<ReportText text={step} />
								</li>
							))}
						</ol>
					</section>
				) : (
					entry.details?.context && (
						<div className={s.figure}>
							<small>{t("why")}</small>
							<ReportText text={entry.details.context} />
						</div>
					)
				)}
				{entry.details?.comparison && (
					<div className={s.compare} data-chart={scale ? "true" : undefined} data-pivot-comparison="">
						{(["before", "after"] as const).map((k) => (
							<div key={k}>
								<small>{t(k)}</small>
								<ReportText text={entry.details?.comparison?.[k] ?? ""} />
								{scale && (
									<div className={s.track} aria-hidden="true">
										<div data-pivot-bar={k} style={{ width: `${scale[k]}%` }} />
									</div>
								)}
							</div>
						))}
					</div>
				)}
				{(["findings", "limits"] as const).map((k) =>
					entry.details?.[k]?.length ? (
						<section key={k}>
							<strong>{t(k)}</strong>
							<ul>
								{entry.details[k].map((line) => (
									<li key={line}>
										<ReportText text={line} />
									</li>
								))}
							</ul>
						</section>
					) : null,
				)}
				{report && <ReportBody work={work} lead={lead} report={report} go={go} />}
				{artifact && <Asset work={work} artifact={artifact} />}
				{parent && (
					<button type="button" className={s.choice} onClick={() => go("library", work.id, parent.result.id)}>
						{t("result")} {parent.number} →
					</button>
				)}
				{entry.evidence && (
					<details className={s.proof} data-pivot-evidence="">
						<summary>{t("evidence")}</summary>
						<ReportText text={entry.evidence} />
					</details>
				)}
				{reply && (
					<div className={s.figure} data-pivot-resolved="">
						<small>{t(reply.kind === "stop" ? "stopped" : "answer")}</small>
						<span>{reply.text}</span>
					</div>
				)}
				{row.waiting && <Send key={entry.id} work={work} question={entry} act={act} pending={pending} />}
				<button type="button" className={s.choice} onClick={() => go("work", work.id)}>
					{t("related")} →
				</button>
			</>
		);
	return (
		<>
			<p>{work.objective}</p>
			{work.executor && <ExecutorFolder session={work.executor} />}
			<ExecutionLink work={work} />
			{question && (
				<button type="button" className={s.choice} onClick={() => go("inbox", work.id, question.id)}>
					{question.text} →
				</button>
			)}
			{(work.status === "running" || question || work.status === "completed" || work.status === "failed") && (
				<Send key={work.pending || work.period} work={work} question={question} act={act} pending={pending} />
			)}
			{active && (
				<button
					type="button"
					data-pivot-stop=""
					disabled={pending}
					onClick={() => act({ op: "stop", id: work.id })}
				>
					{t("stop")}
				</button>
			)}
			<div className={s.figure} data-pivot-history="">
				<strong>{t("history")}</strong>
				{[...work.entries].reverse().map((e) => (
					<div key={e.id} data-pivot-entry={e.kind}>
						<small>
							{t(e.kind)} · <time dateTime={e.at}>{new Date(e.at).toLocaleString()}</time>
						</small>
						{e.kind === "artifact" || e.kind === "result" ? (
							<button type="button" className={s.choice} onClick={() => go("library", work.id, e.id)}>
								{work.artifacts.find((a) => a.id === e.id)?.title || e.text} →
							</button>
						) : (
							<span>
								{(e.kind === "request" || e.kind === "answer") && (
									<OriginLink workId={work.id} requestId={e.id} />
								)}
								{e.text}
							</span>
						)}
						{e.evidence && (
							<small>
								{t("evidence")} · {e.evidence}
							</small>
						)}
					</div>
				))}
			</div>
		</>
	);
}
function Send({ work, question, act, pending }: Controls & { work: Work; question: Entry | undefined }) {
	const { t } = useMessages(messages);
	const [text, setText] = useState("");
	const resume = work.status === "completed" || work.status === "failed";
	async function submit(value: string) {
		if (
			await act({
				op: resume ? "resume" : "deliver",
				id: work.id,
				text: value,
				...(question ? { question: question.id } : {}),
			})
		)
			setText("");
	}
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (text.trim()) void submit(text.trim());
			}}
		>
			{[...new Set(question?.choices)].map((choice) => (
				<button
					type="button"
					className={s.choice}
					key={choice}
					data-pivot-choice={choice}
					disabled={pending}
					aria-pressed={text === choice}
					onClick={() => setText(choice)}
				>
					<span>
						{choice} {question?.details?.recommendation === choice && <b> · {t("recommended")}</b>}
						{question?.details?.options
							?.filter((o) => o.label === choice)
							.map((o) => (
								<span key={o.label}>
									<small>
										{t("benefit")} · {o.benefit}
									</small>
									<small>
										{t("cost")} · {o.cost}
									</small>
								</span>
							))}
					</span>
				</button>
			))}
			<label>
				{t(question ? "free" : "follow")}
				<textarea
					rows={3}
					required
					data-pivot-answer=""
					value={text}
					disabled={pending}
					onChange={(e) => setText(e.target.value)}
				/>
			</label>
			<Button
				type="submit"
				className={s.primary}
				hierarchy="primary"
				data-pivot-resume={resume ? "" : undefined}
				data-pivot-deliver={resume ? undefined : ""}
				disabled={pending || !text.trim()}
			>
				{t(resume ? "resume" : question ? "reply" : "deliver")}
			</Button>
		</form>
	);
}

function FileLink({ session, path }: { session: SessionId; path: string }) {
	const agent = useSessionAgent(session, ["location"]);
	const links = useLinks();
	const { t } = useMessages(messages);
	const location = agent.kind === "ready" ? agent.held.data.location : null;
	const viewer = useMediaViewer()(path);
	const full = location && resolvedPath(location.folder, path);
	if (!location || !full) return null;
	const piece = ["~side", FilePane.part, location.machine, ...pathSegments(full)];
	return (
		<>
			{viewer && <Media key={full} workspace={session} machine={location.machine} path={full} viewer={viewer} />}
			<a
				data-pivot-file=""
				href={links.href({ kind: "workspace", workspace: session }, { kind: "app", app: CodingApp, piece })}
			>
				{t("openFile")} ↗
			</a>
		</>
	);
}
function Asset({
	work,
	artifact,
	inline = false,
	featured = false,
}: {
	work: Work;
	artifact: Artifact;
	inline?: boolean;
	featured?: boolean;
}) {
	const { t } = useMessages(messages);
	const links = useLinks();
	const [piece, setPiece] = useState<readonly string[]>([]);
	const [preview, expand] = useState(inline && artifact.kind === "widget");
	const coding = { kind: "app", app: CodingApp, piece: [] } as const;
	const source =
		(artifact.kind === "widget" || artifact.kind === "document") && work.executor
			? links.href({ kind: "thing", thing: artifact.ref as ThingId, workspace: work.executor }, coding)
			: artifact.kind === "link" && /^https:\/\//i.test(artifact.ref)
				? artifact.ref
				: undefined;

	return (
		<section className={featured ? s.featured : s.asset} data-pivot-asset={artifact.id}>
			<strong>{artifact.title}</strong>
			{inline && <ReportText text={artifact.summary} />}
			<div className={s.figure}>
				{!featured && <small>{t(artifact.kind)}</small>}
				{(artifact.kind === "widget" || artifact.kind === "document") && work.executor ? (
					<>
						<button
							type="button"
							data-pivot-preview=""
							className={s.choice}
							aria-expanded={preview}
							onClick={() => expand(!preview)}
						>
							{t(preview ? "hidePreview" : "preview")}
						</button>
						{preview && (
							<div className={s.preview}>
								<HostedView
									target={{ kind: "thing", thing: artifact.ref as ThingId, workspace: work.executor }}
									piece={piece}
									onPiece={setPiece}
								/>
							</div>
						)}
					</>
				) : null}
				{work.executor && artifact.kind === "file" && <FileLink session={work.executor} path={artifact.ref} />}
				{featured && artifact.kind === "file" ? (
					<details>
						<summary>{t("filePath")}</summary>
						<code data-pivot-ref="">{artifact.ref}</code>
					</details>
				) : !source || artifact.kind === "link" ? (
					<code data-pivot-ref="">{artifact.ref}</code>
				) : null}
				{work.executor && (artifact.kind === "git" || (artifact.kind === "file" && work.project !== "")) && (
					<a
						data-pivot-changes=""
						href={links.href(
							{ kind: "workspace", workspace: work.executor },
							{ ...coding, piece: ["~side", ChangesPaneToken.part] },
						)}
					>
						{t("changes")} ↗
					</a>
				)}
				{source && (
					<a href={source} target="_blank" rel="noopener noreferrer">
						{t("source")} ↗
					</a>
				)}
			</div>
		</section>
	);
}
function ExecutionLink({ work }: { work: Work }) {
	const links = useLinks();
	const { t } = useMessages(messages);
	return work.executor ? (
		<a
			data-pivot-executor=""
			href={links.href({ kind: "workspace", workspace: work.executor }, { kind: "app", app: CodingApp, piece: [] })}
		>
			{t("executor")} ↗
		</a>
	) : null;
}
function ReportBody({
	lead,
	work,
	report,
	go,
}: {
	work: Work;
	report: Report;
	lead: Artifact | undefined;
	go: (page: Page, id: string, entry?: string) => void;
}) {
	const { t } = useMessages(messages);
	const versions = reportsOf(work).reports;
	const notes = report.events.filter((e) => ["progress", "request", "answer", "question", "blocked"].includes(e.kind));
	return (
		<>
			<div className={s.metrics}>
				{report.assets.length > 0 && (
					<span>
						{t("artifact")} <b>{report.assets.length}</b>
					</span>
				)}
				{(["progress", "answer"] as const).map((kind) => {
					const count = notes.filter((e) => e.kind === kind).length;
					return count ? (
						<span key={kind}>
							{t(kind)} <b>{count}</b>
						</span>
					) : null;
				})}
			</div>
			{report.assets
				.filter((a) => a !== lead)
				.map((a) => (
					<Asset key={a.id} work={work} artifact={a} inline />
				))}
			{notes.length > 0 && (
				<details className={s.proof}>
					<summary>
						{t("history")} · {notes.length}
					</summary>
					{notes.map((e) => (
						<div key={e.id} className={s.event}>
							<small>
								{t(e.kind)} · {new Date(e.at).toLocaleTimeString()}
							</small>
							<span>
								{(e.kind === "request" || e.kind === "answer") && (
									<OriginLink workId={work.id} requestId={e.id} />
								)}
								{e.text}
							</span>
						</div>
					))}
				</details>
			)}
			{work.executor && <ExecutionLink work={work} />}
			{report.number > 1 && (
				<button
					type="button"
					className={s.choice}
					onClick={() => go("library", work.id, versions[report.number - 2]?.result.id)}
				>
					← {t("result")} {report.number - 1}
				</button>
			)}
			{report.number < versions.length && (
				<button
					type="button"
					className={s.choice}
					onClick={() => go("library", work.id, versions[report.number]?.result.id)}
				>
					{t("result")} {report.number + 1} →
				</button>
			)}
		</>
	);
}
