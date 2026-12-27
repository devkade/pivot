import type { RouteShape } from "@earendil-works/pi-roam/v1/web";
export const pages = ["main", "inbox", "work", "library", "search"] as const;
export type Page = (typeof pages)[number];
export type Screen = { page: Page; item?: string; entry?: string };
export const navigation: RouteShape<Screen> = {
	parse(parts) {
		const [page = "main", item, entry, ...rest] = parts;
		if (
			!pages.includes(page as Page) ||
			rest.length ||
			(entry !== undefined && (!entry || entry.length > 200 || !item)) ||
			(item !== undefined && (!item || item.length > 200 || page === "main"))
		)
			return undefined;
		return { value: { page: page as Page, ...(item ? { item } : {}), ...(entry ? { entry } : {}) }, inner: [] };
	},
	format({ page, item, entry }) {
		return page === "main" ? [] : item ? [page, item, ...(entry ? [entry] : [])] : [page];
	},
};
