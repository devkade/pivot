// Fake data for prototype v10. Times are minutes since midnight; the fake clock starts at 11:21.
// Everything here is invented; nothing talks to a running Pivot.
(function () {
  const T0 = 11 * 60 + 21;
  const DAY = 24 * 60;

  const workspaces = [
    { id: "pivot", name: "pivot", repo: "pivot", path: "~/pivot", base: "main", host: "central", reachable: true },
    { id: "cataly", name: "Cataly", repo: "cataly", path: "~/cataly", base: "main", host: "node", reachable: false },
    { id: "khu-xai", name: "khu-xai", repo: "khu-xai", path: "~/khu-xai", base: "main", host: "central", reachable: true },
  ];

  const L = (at, k, text, extra) => Object.assign({ at, k, text }, extra || {});
  const hm = (h, m) => h * 60 + m;

  // status: running | waiting | ended. ws: null means Recents (no workspace).
  const tickets = [
    {
      id: "T-142", ws: "pivot", title: "Bump zod@3 in api", status: "waiting", touched: T0 - 2,
      branch: "t/T-142-zod-bump", worktree: ".worktrees/T-142", executors: ["Executor"],
      log: [
        L(hm(11, 2), "PLAN", "4 steps: bump, fix types, update schemas, test"),
        L(hm(11, 5), "SHELL", "pnpm add zod@3 -F api"),
        L(hm(11, 8), "EDIT", "", { files: ["src/api/schema.ts"] }),
        L(hm(11, 11), "EDIT", "", { files: ["src/api/routes.ts"] }),
        L(hm(11, 14), "TEST", "api: 112/112 passed"),
        L(hm(11, 17), "NOTE", "error shape changes in /v1/import, /v1/export after the zod bump"),
        L(hm(11, 19), "ASK", "Approve updated zod schemas?"),
      ],
      files: ["src/api/routes.ts", "src/api/schema.ts", "package.json", "pnpm-lock.yaml"],
    },
    {
      id: "T-139", ws: "pivot", title: "Split sync worker", status: "running", touched: T0 - 14,
      branch: "t/T-139-sync-split", worktree: ".worktrees/T-139", executors: ["Executor"],
      log: [
        L(hm(10, 58), "PLAN", "split the worker into sync and upload loops"),
        L(hm(11, 3), "EDIT", "", { files: ["src/sync/worker.ts"] }),
        L(hm(11, 5), "EDIT", "", { files: ["src/sync/upload.ts"] }),
        L(hm(11, 6), "ASK", "Run the migration on a copy first? → answered by Main: yes, per repo policy"),
        L(hm(11, 7), "TEST", "sync: 41/48 passed, 7 failing in queue order"),
        L(hm(11, 9), "EDIT", "", { files: ["src/sync/queue.ts"] }),
      ],
      files: ["src/sync/worker.ts", "src/sync/upload.ts", "src/sync/queue.ts"],
    },
    {
      id: "T-131", ws: "pivot", title: "Session store refactor", status: "ended", touched: T0 - 3 * DAY,
      branch: "t/T-131-session-store", worktree: ".worktrees/T-131-a", executors: ["Executor a", "Executor b"],
      worktrees: [".worktrees/T-131-a", ".worktrees/T-131-b"],
      log: [
        L(hm(14, 2), "PLAN", "move session store to its own module", { ex: "a" }),
        L(hm(14, 5), "PLAN", "benchmark the redis and sqlite stores", { ex: "b" }),
        L(hm(14, 10), "EDIT", "", { files: ["src/session/store.ts"], ex: "a" }),
        L(hm(14, 22), "TEST", "session: 31/31 passed", { ex: "a" }),
        L(hm(14, 31), "NOTE", "Validate the session row with zod before write; reject unknown keys.", { ex: "a" }),
        L(hm(14, 36), "EDIT", "zod schema for SessionRow", { files: ["src/session/schema.ts"], ex: "a" }),
        L(hm(14, 40), "NOTE", "sqlite wins at our size; zod parse costs 0.2 ms per row", { ex: "b" }),
        L(hm(14, 50), "ASK", "Keep the v1 row format readable? → answered: yes", { ex: "a" }),
        L(hm(15, 0), "END", "benchmark written to docs/session-store.md", { ex: "b" }),
        L(hm(15, 12), "END", "merged to main · worktree kept", { ex: "a" }),
      ],
      files: ["src/session/store.ts", "src/session/schema.ts", "docs/session-store.md"],
    },
    {
      id: "T-124", ws: "pivot", title: "Config loader cleanup", status: "ended", touched: T0 - 15 * DAY,
      branch: "t/T-124-config", worktree: ".worktrees/T-124", executors: ["Executor"],
      log: [
        L(hm(9, 40), "PLAN", "replace hand checks with a zod schema in the config loader"),
        L(hm(9, 52), "EDIT", "", { files: ["src/config/load.ts"] }),
        L(hm(10, 4), "TEST", "config: 22/22 passed"),
        L(hm(10, 9), "END", "merged to main · worktree pruned"),
      ],
      files: ["src/config/load.ts"],
    },
    {
      id: "T-150", ws: "cataly", title: "Fix image upload retry", status: "waiting", touched: T0 - 18,
      branch: "t/T-150-upload-retry", worktree: ".worktrees/T-150", executors: ["Executor"],
      log: [
        L(hm(10, 41), "PLAN", "find why uploads fail twice before they pass"),
        L(hm(10, 47), "SHELL", "grep -c 'retry' logs/retry.log"),
        L(hm(10, 52), "NOTE", "upload meta is parsed by zod on node before the retry decision"),
        L(hm(10, 55), "EDIT", "", { files: ["src/upload/retry.ts"] }),
        L(hm(10, 58), "ASK", "Cap upload retries at 3 or 5?"),
      ],
      files: ["src/upload/retry.ts", "logs/retry.log"],
    },
    {
      id: "T-147", ws: "cataly", title: "Thumbnail cache", status: "ended", touched: T0 - 5 * DAY,
      branch: "t/T-147-thumbs", worktree: ".worktrees/T-147", executors: ["Executor"],
      log: [
        L(hm(16, 3), "PLAN", "cache thumbnails by content hash"),
        L(hm(16, 20), "EDIT", "", { files: ["src/thumbs/cache.ts"] }),
        L(hm(16, 34), "END", "merged to main · worktree kept"),
      ],
      files: ["src/thumbs/cache.ts"],
    },
    {
      id: "T-157", ws: null, title: "Draft release notes", status: "waiting", touched: T0 - 60,
      branch: null, worktree: null, executors: ["Executor"],
      log: [
        L(hm(10, 12), "PLAN", "draft v0.14 notes from merged PRs"),
        L(hm(10, 15), "SHELL", "gh pr list --state merged --limit 40"),
        L(hm(10, 18), "EDIT", "", { files: ["CHANGELOG.md"] }),
        L(hm(10, 21), "ASK", "Publish the draft to the changelog?"),
      ],
      files: ["CHANGELOG.md"],
    },
    {
      id: "T-155", ws: null, title: "Compare OCR libs", status: "ended", touched: T0 - 2 * DAY,
      branch: null, worktree: null, executors: ["Executor"],
      log: [
        L(hm(13, 0), "PLAN", "compare three OCR libraries on 20 scanned pages"),
        L(hm(13, 25), "NOTE", "bundle size: zod 13 kB vs valibot 1 kB for the result schema"),
        L(hm(13, 40), "END", "report written to ocr-compare.md"),
      ],
      files: ["ocr-compare.md"],
    },
    {
      id: "T-149", ws: null, title: "Rename env vars", status: "ended", touched: T0 - 6 * DAY,
      branch: null, worktree: null, executors: ["Executor"],
      log: [
        L(hm(9, 0), "PLAN", "rename PIVOT_* env vars to the new prefix"),
        L(hm(9, 30), "END", "list of 14 renames written to env-renames.md"),
      ],
      files: ["env-renames.md"],
    },
  ];

  const inbox = [
    {
      ticket: "T-157", type: "APPROVAL", since: T0 - 60,
      asked: "Publish the draft to the changelog?",
      context: ["7 entries drafted from merged PRs", "2 entries are flagged internal-only"],
      chips: ["CHANGELOG.md", "draft v0.14"],
      options: [
        { label: "Publish without internal entries", effect: "5 entries go live now", rec: true },
        { label: "Hold", effect: "draft stays in Recents" },
      ],
    },
    {
      ticket: "T-150", type: "QUESTION", since: T0 - 18,
      asked: "Cap upload retries at 3 or 5?",
      context: ["p95 upload 4.2 s; failures cluster in tries 1–2", "node is unreachable now; answer is kept"],
      chips: ["retry.log"],
      options: [
        { label: "3 retries", effect: "fails faster; ~0.4% of uploads show an error", rec: true },
        { label: "5 retries", effect: "slower failure; ~0.1% show an error" },
      ],
    },
    {
      ticket: "T-142", type: "APPROVAL", since: T0 - 2,
      asked: "zod@3 changes error shapes in 2 routes. Approve the updated schemas?",
      context: ["Tests 112/112 pass in the worktree", "Breaking only for /v1/import and /v1/export errors"],
      chips: ["diff +48 −31", "routes.ts"],
      options: [
        { label: "Approve schemas", effect: "merge-ready; clients see new error field names", rec: true },
        { label: "Keep zod@2 shims", effect: "+1 file; no client change" },
      ],
    },
  ];

  // Main's conversation. kind: you | main | behalf
  const main = [
    { kind: "you", at: T0, text: "What is left on the zod bump?" },
    {
      kind: "main", at: T0, title: "T-142 waits on one approval",
      table: [["tests in worktree", "112/112"], ["schema change", "needs you"]],
      text: "It is in your Inbox with a recommendation.",
    },
    { kind: "behalf", at: hm(11, 6), ticket: "T-139", q: "Run the migration on a copy first?", a: "yes", why: "per repo policy", alt: "no, migrate in place" },
    { kind: "behalf", at: hm(10, 44), ticket: "T-150", q: "Keep the old upload endpoint?", a: "yes", why: "one release", alt: "no, remove it now" },
  ];

  // Code shown in the diff and editor panes. Other files get a generated body.
  const code = {
    "src/api/schema.ts": [
      'import { z } from "zod";',
      "",
      "export const ImportRow = z.object({",
      "  id: z.string().uuid(),",
      "  name: z.string().min(1),",
      "  tags: z.array(z.string()).default([]),",
      "});",
      "",
      "export const ImportError = z.object({",
      "  code: z.enum([\"invalid\", \"duplicate\"]),",
      "  issues: z.array(z.object({ path: z.string(), message: z.string() })),",
      "});",
      "",
      "export type ImportRow = z.infer<typeof ImportRow>;",
      "export type ImportError = z.infer<typeof ImportError>;",
      "",
      "export const ExportQuery = z.object({",
      "  since: z.coerce.date().optional(),",
      "  limit: z.coerce.number().int().max(500).default(100),",
      "});",
    ],
    "src/api/routes.ts": [
      'import { ImportRow, ImportError, ExportQuery } from "./schema";',
      'import { router } from "./router";',
      "",
      'router.post("/v1/import", async (req, res) => {',
      "  const parsed = ImportRow.array().safeParse(req.body);",
      "  if (!parsed.success) {",
      "    const issues = parsed.error.issues.map((i) => ({",
      '      path: i.path.join("."),',
      "      message: i.message,",
      "    }));",
      '    return res.status(422).json(ImportError.parse({ code: "invalid", issues }));',
      "  }",
      "  await store.insert(parsed.data);",
      "  res.status(204).end();",
      "});",
      "",
      'router.get("/v1/export", async (req, res) => {',
      "  const q = ExportQuery.parse(req.query);",
      "  res.json(await store.list(q));",
      "});",
    ],
  };

  // Hunks for T-142's diff (worktree vs main).
  const diffs = {
    "T-142": {
      "src/api/routes.ts": { add: 32, del: 20, hunks: [
        { head: "@@ -4,9 +4,13 @@ router.post(\"/v1/import\"", lines: [
          [" ", 'router.post("/v1/import", async (req, res) => {'],
          ["-", "  const result = ImportRow.array().safeParse(req.body);"],
          ["-", "  if (!result.success) return res.status(422).json(result.error.flatten());"],
          ["+", "  const parsed = ImportRow.array().safeParse(req.body);"],
          ["+", "  if (!parsed.success) {"],
          ["+", "    const issues = parsed.error.issues.map((i) => ({"],
          ["+", '      path: i.path.join("."),'],
          ["+", "      message: i.message,"],
          ["+", "    }));"],
          ["+", '    return res.status(422).json(ImportError.parse({ code: "invalid", issues }));'],
          ["+", "  }"],
          [" ", "  await store.insert(parsed.data);"],
        ] },
        { head: "@@ -18,4 +22,4 @@ router.get(\"/v1/export\"", lines: [
          ["-", "  const q = ExportQuery.parse(req.query) as ExportQueryV2;"],
          ["+", "  const q = ExportQuery.parse(req.query);"],
          [" ", "  res.json(await store.list(q));"],
        ] },
      ] },
      "src/api/schema.ts": { add: 12, del: 9, hunks: [
        { head: "@@ -8,6 +8,10 @@ export const ImportRow", lines: [
          ["-", "export const ImportError = z.object({ formErrors: z.array(z.string()) });"],
          ["+", "export const ImportError = z.object({"],
          ["+", '  code: z.enum(["invalid", "duplicate"]),'],
          ["+", "  issues: z.array(z.object({ path: z.string(), message: z.string() })),"],
          ["+", "});"],
          [" ", ""],
          [" ", "export type ImportRow = z.infer<typeof ImportRow>;"],
        ] },
      ] },
      "package.json": { add: 1, del: 1, hunks: [
        { head: "@@ -21,7 +21,7 @@ \"dependencies\"", lines: [
          ["-", '    "zod": "^2.4.1",'],
          ["+", '    "zod": "^3.23.8",'],
        ] },
      ] },
      "pnpm-lock.yaml": { add: 3, del: 1, hunks: [
        { head: "@@ -402,4 +402,6 @@ packages:", lines: [
          ["-", "  /zod@2.4.1:"],
          ["+", "  /zod@3.23.8:"],
          ["+", "    resolution: {integrity: sha512-XBx9…}"],
          ["+", "    dev: false"],
        ] },
      ] },
    },
  };

  // Clock script. Each entry runs once when the fake clock reaches `at`.
  // The handlers live in app.js (they need the state helpers); here only the timeline.
  const timeline = [
    { at: hm(11, 23), do: "log", ticket: "T-139", line: { k: "TEST", text: "sync: 48/48 passed after the queue fix" } },
    { at: hm(11, 25), do: "behalf", ticket: "T-139", q: "Export SyncRunner under the old name SyncWorker too?", a: "yes", why: "keep the old export one release, per repo policy", alt: "no, rename it everywhere now" },
    {
      at: hm(11, 27), do: "ask", item: {
        ticket: "T-139", type: "QUESTION",
        asked: "Run the sync worker in its own process now, or keep it a thread?",
        context: ["uploads stall sync for up to 900 ms today", "a process adds ~40 MB RSS on central"],
        chips: ["worker.ts", "bench.txt"],
        options: [
          { label: "Own process", effect: "no stalls; +40 MB on central", rec: true },
          { label: "Keep a thread", effect: "no new memory; stalls stay" },
        ],
      },
    },
    { at: hm(11, 28), do: "host", ws: "cataly", reachable: true },
    {
      at: hm(11, 30), do: "new", ticket: {
        id: "T-158", ws: "khu-xai", title: "Index lecture PDFs", status: "running",
        branch: "t/T-158-pdf-index", worktree: ".worktrees/T-158", executors: ["Executor"],
        log: [{ k: "PLAN", text: "extract text from 40 lecture PDFs and build a search index" }],
        files: ["src/index/build.ts", "data/lectures.json"],
      },
    },
    { at: hm(11, 32), do: "behalf", ticket: "T-158", q: "Store the index under data/ or .cache/?", a: "data/", why: "the repo keeps generated data there", alt: ".cache/" },
    {
      at: hm(11, 34), do: "ask", item: {
        ticket: "T-158", type: "APPROVAL",
        asked: "Add pdfjs-dist (2.1 MB) to khu-xai?",
        context: ["40 PDFs; 6 are scans with no text layer", "pdftotext loses the page layout of slides"],
        chips: ["package.json", "sample.pdf"],
        options: [
          { label: "Add pdfjs-dist", effect: "parses all 40 PDFs with layout", rec: true },
          { label: "Use pdftotext CLI", effect: "no new dependency; slide layout lost" },
        ],
      },
    },
  ];

  // What a Ticket does after the person answers, in minutes after the answer.
  const after = {
    "T-142": [[1, "TEST", "api: 112/112 passed with the approved schemas"], [3, "END", "merged to main · worktree kept"]],
    "T-139": [[2, "EDIT", "", ["src/sync/process.ts"]], [4, "TEST", "sync: 48/48 passed"], [6, "END", "merged to main · worktree kept"]],
    "T-157": [[2, "END", "5 entries published to CHANGELOG.md"]],
    "T-150": [[2, "TEST", "upload: 19/19 passed"], [4, "END", "merged to main · worktree kept"]],
    "T-158": [[2, "SHELL", "pnpm add pdfjs-dist"], [5, "END", "index of 40 PDFs written to data/lectures.json"]],
  };

  window.PV_DATA = { T0, DAY, workspaces, tickets, inbox, main, code, diffs, timeline, after };
})();
