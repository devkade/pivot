import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { callAnswer, openPage, owner, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { Desk } from "../work.ts";
import { defaults } from "./fixture.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
it(
	"opens a dedicated Main, accepts an executor question on mobile and finds its report",
	{ skip: !process.env.CHROMIUM_BIN },
	async () => {
		const page = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { width: 1200, height: 850, phone: false } },
			ctx,
		);
		try {
			const b = page.browser;
			const tool = (code: string) => callAnswer("codemode", { code });
			const file = join(page.server.home, "sum #1.mjs");
			await writeFile(file, "export const total = 55;");
			const client = await defaults(page.server, [
				tool(
					`return await tools.kd__pivot__executor__ask({id:'decision',period:'decision',text:'Choose color',details:{context:'Choose a theme',recommendation:'Blue',options:[{label:'Blue',benefit:'Contrast',cost:'Cool'},{label:'Green',benefit:'Natural',cost:'Bright'}]}})`,
				),
				"Waiting",
				tool(
					`return await tools.kd__pivot__executor__publish({id:'decision',period:'decision.2',kind:'file',ref:${JSON.stringify(file)},title:'Total',text:'Sum file'})`,
				),
				tool(
					`return await tools.kd__pivot__executor__publish({id:'decision',period:'decision.2',kind:'git',ref:'HEAD',title:'Changes',text:'Repository'})`,
				),
				tool(
					`return await tools.kd__pivot__executor__publish({id:'decision',period:'decision.2',kind:'link',ref:'https://example.org/',title:'Findings',text:'A report'})`,
				),
				tool(
					`return await tools.kd__pivot__executor__complete({id:'decision',period:'decision.2',text:'Done',evidence:'Blue confirmed',details:{findings:['Color applied'],comparison:{before:'Green',after:'Blue'},limits:['Desktop only']}})`,
				),
				"Finished",
			]);
			await page.open("/?app=pi.home.app");
			await b.click("[data-pivot-launch]");
			await b.wait(`document.querySelector('[data-pivot-main] [data-composer-field]')`);
			await b.click("[data-pivot-nav=work]");
			await b.type("[data-pivot-main] [data-message]", "Review this");
			await b.click("[data-pivot-nav=search]");
			await b.wait(`document.querySelector('[data-pivot-main] [data-message]').textContent.includes('Review this')`);
			await client.root(async (c) => {
				const desk = await c.get(Desk, {});
				await desk.act({ op: "delegate", requestId: "decision", text: "Choose color", title: "Design" }, c);
			}, ctx);
			await b.click("[data-pivot-nav=inbox]");
			await b.wait(`document.querySelector('[data-pivot-kind=question]')`);
			await b.size({ width: 390, height: 844, phone: true });
			await b.click("[data-pivot-kind=question]");
			await b.wait(
				`document.body.innerText.includes('Choose a theme') && document.querySelector('[data-pivot-choice=Blue]')?.innerText.includes('Contrast')`,
			);
			await b.click("[data-pivot-choice=Blue]");
			await b.wait(
				`document.querySelector('[data-pivot-answer]').value==='Blue' && document.querySelector('[data-pivot-main] [data-message]').textContent.includes('Review this')`,
			);
			await b.click("[data-pivot-deliver]");
			await b.wait(`!document.querySelector('[data-pivot-deliver]')`);
			await b.click("[data-pivot-menu]");
			await b.click("[data-pivot-nav=library]");
			await b.wait(
				`document.querySelector('[data-pivot-kind=result]') && !document.querySelector('[data-pivot-kind=artifact]')`,
			);
			await b.click("[data-pivot-kind=result]");
			await b.wait(
				`document.querySelector('[data-pivot-detail]')?.textContent.includes('Findings') && document.documentElement.scrollWidth<=innerWidth`,
			);
			await b.wait(
				`document.querySelector('[data-pivot-comparison]')?.innerText.includes('Green') && document.body.innerText.includes('Desktop only') && !document.querySelector('[data-pivot-evidence]').open`,
			);
			await b.click("[data-pivot-evidence] summary");
			await b.wait(`document.querySelector('[data-pivot-evidence]')?.textContent.includes('Blue confirmed')`);
			await b.wait(
				`document.querySelector('[data-pivot-file]') && document.querySelector('[data-pivot-changes]')?.href.includes('pi.vcs.changes')`,
			);
			const changesUrl = await b.evaluate<string>(`document.querySelector('[data-pivot-changes]').href`);
			const fileUrl = await b.evaluate<string>(`document.querySelector('[data-pivot-file]').href`);
			await b.size({ width: 1200, height: 850, phone: false });
			await b.click("[data-pivot-back]");
			await b.type("[data-pivot-search]", "Blue confirmed");
			await b.evaluate(
				`const filter = document.querySelector('[data-pivot-filter]'); filter.value='scratch'; filter.dispatchEvent(new Event('change', {bubbles:true}))`,
			);
			await b.click("[data-pivot-kind=result]");
			await b.click("[data-pivot-read]");
			await b.wait(
				`!document.querySelector('[data-pivot-detail]') && document.querySelector('[data-pivot-page=library] [data-pivot-kind=result][data-pivot-unread=false]') && document.querySelector('[data-pivot-search]').value==='Blue confirmed' && document.querySelector('[data-pivot-filter]').value==='scratch'`,
			);
			await b.click("[data-pivot-kind=result]");
			await b.size({ width: 390, height: 844, phone: true });
			await b.click("[data-pivot-insert]");
			await b.wait(
				`document.querySelector('[data-pivot-page=library] [data-message]')?.textContent.includes('Blue confirmed')`,
			);
			await b.click("[data-pivot-menu]");
			await b.click("[data-pivot-nav=main]");
			await b.wait(
				`document.querySelector('[data-pivot-page=main] [data-message]')?.textContent.includes('Review this')`,
			);
			await b.wait(
				`document.querySelectorAll('[data-pivot-notice]').length===2 && !document.body.innerText.includes('Finished')`,
			);
			await b.open(changesUrl);
			await b.wait(`document.body.innerText.includes('is in no repository')`);
			await b.open(fileUrl);
			await b.wait(
				`document.querySelector('[data-files-pane-file]')?.getAttribute('data-files-pane-file') === ${JSON.stringify(file)} && document.body.innerText.includes('export const total')`,
			);
		} finally {
			await page.close(ctx);
		}
	},
);

it("sends directly to Main while viewing Work", { skip: !process.env.CHROMIUM_BIN }, async () => {
	const page = await openPage(
		{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { width: 1200, height: 850, phone: false } },
		ctx,
	);
	try {
		const b = page.browser;
		await defaults(page.server, [callAnswer("bash", { command: "sleep 1" }), "Main received the message"]);
		await page.open("/?app=pi.home.app");
		await b.click("[data-pivot-launch]");
		await b.click("[data-pivot-nav=work]");
		await b.type("[data-pivot-page=work] [data-message]", "Review this");
		await b.click("[data-pivot-main] [data-composer-send]");
		await b.wait(`document.querySelector('[data-pivot-page=work] [data-message]')?.textContent === ''`);
		await b.wait(`document.querySelector('[data-pivot-running]')?.textContent === 'Main'`);
		await b.click("[data-pivot-running]");
		await b.wait(
			`document.body.innerText.includes('Main received the message') && document.body.innerText.includes('Review this')`,
		);
	} finally {
		await page.close(ctx);
	}
});

it(
	"resizes the Inbox report and keeps the composer free of extra navigation",
	{ skip: !process.env.CHROMIUM_BIN },
	async () => {
		const page = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { width: 1200, height: 850, phone: false } },
			ctx,
		);
		try {
			const b = page.browser;
			const client = await defaults(page.server, [
				callAnswer("bash", { command: "sleep 1" }),
				callAnswer("codemode", {
					code: `return await tools.kd__pivot__executor__complete({id:'sum',period:'sum',text:'✓ Total is **55**',evidence:'5 × 11 = **55**',details:{findings:['Sum → **55**'],limits:['Example'],comparison:{before:'**0**',after:'**55**'}}})`,
				}),
				"Finished",
			]);
			await page.open("/?app=pi.home.app");
			await b.click("[data-pivot-launch]");
			await b.click("[data-pivot-nav=inbox]");
			await b.wait(
				`document.querySelector('[data-pivot-main] [data-message]') && getComputedStyle(document.querySelector('[data-pivot-main]')).borderTopWidth === '0px' && !document.querySelector('[data-pivot-main] button:not([data-composer] button)')`,
			);
			await client.root(async (c) => {
				const desk = await c.get(Desk, {});
				await desk.act({ op: "delegate", requestId: "sum", text: "Add numbers from 1 to 10", title: "Sum" }, c);
			}, ctx);
			await b.wait(`document.querySelector('[data-pivot-running]')?.textContent === 'Sum'`);
			await b.click("[data-pivot-running]");
			await b.wait(`document.querySelector('[data-pivot-page=work] [data-pivot-history]')`);
			await b.click("[data-pivot-nav=inbox]");
			await b.click("[data-pivot-kind=result]");
			await b.wait(`!document.querySelector('[data-pivot-running]')`);
			await b.wait(
				`document.querySelector('[data-pivot-summary] [data-transcript-answer] [data-transcript-markdown] strong')?.textContent==='55' && document.querySelector('[data-pivot-comparison] strong')?.textContent==='0' && document.querySelector('[data-pivot-detail] li strong')?.textContent==='55' && document.querySelector('[data-pivot-evidence] strong')?.textContent==='55'`,
			);
			await b.wait(
				`(() => {
                    const ctx = document.createElement('canvas').getContext('2d');
                    ctx.fillStyle = getComputedStyle(document.querySelector('[data-pivot-read]')).backgroundColor;
                    ctx.fillRect(0, 0, 1, 1);
                    const [r,g,b] = ctx.getImageData(0, 0, 1, 1).data;
                    return g > r && g > b;
                })()`,
			);
			const divider = "[data-pivot-divider]";
			const share = (fraction: number) =>
				b.wait(`(() => {
            const layout = document.querySelector('[data-pivot-split]');
            const report = layout?.querySelector('[data-pivot-detail]');
            return report && Math.abs(report.getBoundingClientRect().width / layout.clientWidth - ${fraction}) < 0.005;
        })()`);
			await share(0.7);
			const box = await b.box("[data-pivot-split]");
			await b.drag(divider, box.x + box.width * 0.45, box.y + box.height / 2);
			await share(0.55);
			await b.reload();
			await share(0.55);
			await b.evaluate(
				`document.querySelector('[data-pivot-divider]').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))`,
			);
			await share(0.57);
			await b.evaluate(
				`document.querySelector('[data-pivot-divider]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`,
			);
			await share(0.7);
			await b.size({ width: 390, height: 844, phone: true });
			await b.wait(
				`!document.querySelector('[data-pivot-divider]') && document.querySelector('[data-pivot-detail]')?.clientWidth === innerWidth && document.querySelector('[data-pivot-main] [data-message]')`,
			);
			await b.click("[data-pivot-read]");
			await b.wait(
				`document.querySelector('[data-pivot-page=inbox]') && !document.querySelector('[data-pivot-detail], [data-pivot-kind=result]')`,
			);
		} finally {
			await page.close(ctx);
		}
	},
);
it(
	"shows registered media, explicit comparisons and process steps on desktop and mobile",
	{ skip: !process.env.CHROMIUM_BIN },
	async () => {
		const page = await openPage(
			{ plugins: [root, TEST_MODEL_PROVIDER], as: owner, viewport: { width: 1200, height: 850, phone: false } },
			ctx,
		);
		try {
			const b = page.browser;
			const folder = page.server.home;
			// A solid blue frame and a silent one-second VP8 clip, both 96 × 54.
			await writeFile(
				join(folder, "screen.png"),
				Buffer.from(
					"iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAhklEQVR4nO3QwQ3AIBDAsENi/5XbCVCe8LAniLJmvuFs3w54nUHBoGBQMCgYFAwKBgWDgkHBoGBQMCgYFAwKBgWDgkHBoGBQMCgYFAwKBgWDgkHBoGBQMCgYFAwKBgWDgkHBoGBQMCgYFAwKBgWDgkHBoGBQMCgYFAwKBgWDgkHBoGBQMCj8ct8B1UJG4x0AAAAASUVORK5CYII=",
					"base64",
				),
			);
			await writeFile(
				join(folder, "demo.webm"),
				Buffer.from(
					"GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIkEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggElTbuMU6uEHFO7a1OsggIO7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjIuMTIuMTAyV0GNTGF2ZjYyLjEyLjEwMkSJiECPQAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgW7QMcO5aAW5yBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhB3NZQDgkLCBYLqBNpqBAlWwhFW5gQESVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjIuMTIuMTAyc3PWY8CLY8WIFu0DHDuWgFtnyKFFo4dFTkNPREVSRIeUTGF2YzYyLjI4LjEwMiBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAxLjAwMDAwMDAwMAAfQ7Z14+eBAKPGgQAAgPADAJ0BKmAANgAARwiFhYiFhIgCAgJ1qgP4AgbBLNPqHDhw4cOHDhkA/v9NEv/8WFfxYV/FhX/xYV/8/M7txfzmAKOWgQH0ANEBAAUQrAAYABhYL/QACIUoABxTu2uRu4+zgQC3iveBAfGCAabwgQM=",
					"base64",
				),
			);
			const client = await defaults(page.server, [
				...["notes.txt", "screen.png", "demo.webm", "missing.png"].map((name) =>
					callAnswer("codemode", {
						code: `return await tools.kd__pivot__executor__publish({id:'visual',period:'visual',kind:'file',ref:${JSON.stringify(join(folder, name))},title:'${name}',text:'Sample'})`,
					}),
				),
				callAnswer("codemode", {
					code: `return await tools.kd__pivot__executor__complete({id:'visual',period:'visual',text:'**Latency** dropped.',evidence:'Trace',details:{comparison:{before:'120 ms',after:'60 ms'},context:'Flow: Start → Load → Show'}})`,
				}),
				"Finished",
			]);
			await page.open("/?app=pi.home.app");
			await b.click("[data-pivot-launch]");
			await b.click("[data-pivot-nav=inbox]");
			await client.root(async (c) => {
				const desk = await c.get(Desk, {});
				await desk.act({ op: "delegate", requestId: "visual", text: "Show results", title: "Latency" }, c);
			}, ctx);
			const check = async () => {
				await b.click("[data-pivot-kind=result]");
				await b.wait(
					`document.querySelector('[data-files-image]')?.naturalWidth===96 && document.querySelector('[data-files-video]')?.readyState>=1`,
				);
				await b.wait(
					`(() => {
                    const video = document.querySelector('[data-files-video]');
                    const detail = document.querySelector('[data-pivot-detail]');
                    const image = detail.querySelector('[data-files-image]');
                    const missing = detail.querySelector('[data-pivot-unavailable]')?.closest('[data-pivot-asset]');
                    return video.controls && !video.autoplay && video.paused && video.videoWidth === 96
                        && detail.querySelector('[data-pivot-asset]').innerText.includes('screen.png')
                        && detail.querySelectorAll('[data-pivot-asset]').length === 4 && missing?.querySelector('[data-pivot-file]')
                        && image.getBoundingClientRect().bottom <= detail.getBoundingClientRect().bottom && image.clientWidth > 0
                        && detail.scrollWidth <= detail.clientWidth && detail.querySelectorAll('[data-pivot-flow] li').length === 3
                        && detail.querySelector('[data-pivot-bar=after]').style.width === '50%'
                        && !detail.querySelector('[data-pivot-evidence]').open;
                })()`,
				);
			};
			await check();
			await b.click("[data-pivot-nav=library]");
			await b.size({ width: 390, height: 844, phone: true });
			await check();
			await b.click("[data-pivot-read]");
			await b.wait(
				`document.querySelector('[data-pivot-page=library] [data-pivot-kind=result][data-pivot-unread=false]') && !document.querySelector('[data-pivot-detail]')`,
			);
		} finally {
			await page.close(ctx);
		}
	},
);
