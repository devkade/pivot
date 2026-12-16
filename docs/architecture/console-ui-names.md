# Console UI names

Use the **Pivot name** to point to a location, and the [UI Pattern Atlas](https://ui-pattern-atlas.pages.dev/en/) name to describe its interaction: “open the **Models tab** in the phone **utility panel**” or “change the **model picker** in the Ticket **composer**.” The [glossary](../../GLOSSARY.md) still owns domain names such as Ticket, Main Session, Executor, Extension, Settings, Report, and Health board.

**Match** means the same job, not a pixel-for-pixel copy. **Partial** names a nearby Atlas pattern and the difference. **None** means no direct pattern was found in the English Atlas catalog; keep the Pivot name.

## Where to look

```text
DESKTOP · both sidebars open, a Report document in front
┌──────────────┬─────────────────────────────────────────────────┬────────────────────┐
│ D1 Inbox ≣ ◫ │ D4 Tab bar: [◫] tabs … + [update] [◫]            │ D5 ☐ tabs … + ☐    │
├──────────────┼─────────────────────────────────────────────────┼────────────────────┤
│ Main 중앙 탭  │ D6 Location bar: ‹ › Inbox › T / Report #N       │ Main              │
│ Inbox 2      │    Ticket 세션으로 · Main 대화로 · ✓ 확인함       │   확인함은 오지 않음 │
│  정할 것      ├─────────────────────────────────────────────────┤ C2 Main transcript │
│  새 도착      │ D7 Report document / Ticket session / Main tab  │   나 · Main ·      │
│  처리됨       │    / new tab                                    │   T Executor       │
│ [Tickets +   │                                                 │   arrivals         │
│  search]     │ C3 Composer (follow-up, answer, or the session) │ C3 Composer        │
│ D2 Pivot ▥ ☾ │                                                 │                    │
│ [settings]   │                                                 │ J1 job list        │
├──────────────┴─────────────────────────────────────────────────┴────────────────────┤
│ D8 Status bar: ● 연결됨 · 점검 항목 없음                              tailnet address  │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

```text
PHONE · the same centre, two drawers over it
┌───────────────────────────┐ ┌───────────────────────────┐ ┌───────────────────────────┐
│ P1 ☐ tabs … +          ☐ │ │ P1 ☐ tabs … +          ☐ │ │ P1 ☐ tabs … +          ☐ │
├───────────────────────────┤ ├──────────────────────┬────┤ ├────┬──────────────────────┤
│ D6 ‹ › path               │ │ P2 left drawer       │ ░░ │ │ ░░ │ P3 right drawer      │
│ [Report actions row]      │ │    Inbox / Tickets   │ ░░ │ │ ░░ │    Main              │
│ D7 document               │ │    Main row          │ ░░ │ │ ░░ │    transcript        │
│ C3 Composer               │ │    foot              │ ░░ │ │ ░░ │    composer          │
└───────────────────────────┘ └──────────────────────┴────┘ └────┴──────────────────────┘
```

## Frame, navigation, and browser chrome

| Where | Pivot name and current anchor | Atlas pattern and fit |
| --- | --- | --- |
| Desktop, whole frame | **Desktop shell** (`.frame.desk`): left sidebar (`.sidebar.lside`), centre (`.body.center`), Main sidebar (`.mainbar.rside`) and the status bar under them (`.statusbar`) | Partial · [Sidebar Layout](https://ui-pattern-atlas.pages.dev/en/patterns/sidebar-layout) with two side areas. |
| D1 · left sidebar's first row | **Inbox** and **Ticket list** tabs; **fold** (`.toggle-sidebar`); **Main row** (`.lnav`), **Main unread count** (`.lnav-count`, `.lview-count`), phone Main drawer button (`.drawer-right-toggle`) | Match · [Segmented Control](https://ui-pattern-atlas.pages.dev/en/patterns/segmented-control) for the two lists; [Collapsible Panel](https://ui-pattern-atlas.pages.dev/en/patterns/collapsible-panel) for the fold; [Badge](https://ui-pattern-atlas.pages.dev/en/patterns/badge) for the count, as the Inbox's own names it with a number beside the list's name. |
| D1 · left sidebar's list | **Inbox** (`.lview`), **Ticket group** (`.inbox-ticket-group`), question and Report rows (`.inbox-row`), bands (`.inbox-band`), **나중에** (`.inbox-aside`), **처리됨** (`.inbox-band-toggle`, `.inbox-handled`); **Ticket list** (`.nav-items`) and **search** (`.title-search`) | Partial · [List](https://ui-pattern-atlas.pages.dev/en/patterns/list); [Search Field](https://ui-pattern-atlas.pages.dev/en/patterns/search-field) for the Ticket search. |
| D2 · left sidebar's foot (`.side-foot`) | **One row** (`.brandrow`): logo, instance (`.identity-instance`), **usage** (`.toggle-usage`), **theme** (`.toggle-theme`) and **settings** (`.toggle-settings`); phone second row (`.wsrow`): **connection indicator** (`.conn`), **Health board summary** (`.health-summary`) and **tailnet address** (`.tailnet`) | [Icon Button](https://ui-pattern-atlas.pages.dev/en/patterns/icon-button) for the buttons; [Status Dot](https://ui-pattern-atlas.pages.dev/en/patterns/status-dot) for the connection; [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure) for the Health board. |
| D8 · along the frame's bottom, desktop only | **Status bar** (`footer.statusbar`): **connection indicator** (`.conn`), **Health board summary** (`.health-summary`) and **tailnet address** (`.tailnet`) | [Status Dot](https://ui-pattern-atlas.pages.dev/en/patterns/status-dot) for the connection; [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure) for the Health board. |
| D4 / P1 · centre's first row | **Tab bar** (`.tabbar`), **tabs** (`.tabs`), **tab label** (`.tab-label`), **close** (`.tab-close`), **new tab** (`.tab-add`), **update chip** (`.update`); phone **drawer buttons** (`.drawer-left-toggle`, `.drawer-right-toggle`) | Match · [Tabs](https://ui-pattern-atlas.pages.dev/en/patterns/tabs). Partial · [Scrollable Tabs](https://ui-pattern-atlas.pages.dev/en/patterns/scrollable-tabs) without edge arrows. |
| D6 · under the tab bar | **Location bar** (`.location-bar`): back and forward (`.location-nav`), **path**, Report actions (`.report-action`) and **확인함** (`.report-handle`) | Partial · [History Back](https://ui-pattern-atlas.pages.dev/en/patterns/history-back); none for the path with the Report's actions. |
| D7 · the centre's panel (`#body-panel`) | **Report document** (`.report-page`), **gate** (`.report-gate`), **question**, result Report composer (`.composer-ref`) and question Report composer. Other panels: **Ticket session**, **Main’s tab**, **new tab** (`.new-tab`) | None for a page per Report reached from a short arrival. [Radio Group](https://ui-pattern-atlas.pages.dev/en/patterns/radio-group) for the options. |
| D5 / P3 · the right area | **Right tab area** (`.mainbar`) with its own **tab bar** (`.right-bar`, `.right-tabs`), **panel** (`#right-panel`) and **fold** (`.toggle-main`); the Main tab's head (`.mainbar-head`), Report **groups** (`.report-group`, `.report-group-head`), question (`.report-pointer`) and ref (`.report-open`) | Match · [Tabs](https://ui-pattern-atlas.pages.dev/en/patterns/tabs): the centre and the right area draw the same bar. Partial · [Collapsible Panel](https://ui-pattern-atlas.pages.dev/en/patterns/collapsible-panel) for the fold. |
| P2 / P3 · over the centre | **Left drawer** (`#phone-left`), **right drawer** (`#phone-right`) and **scrim** (`.scrim`) | Match · [Drawer](https://ui-pattern-atlas.pages.dev/en/patterns/drawer). |
| Both · first Tab focus | **Skip link** (`.skip-link`) | Match · [Skip Link](https://ui-pattern-atlas.pages.dev/en/patterns/skip-link). |
| Both · over either shell, Cmd/Ctrl+K | **Command palette** (`.command-palette`), search field (`.palette-query`) | Match · [Command Palette](https://ui-pattern-atlas.pages.dev/en/patterns/command-palette). |
| Both · over either shell, from `+` or the palette | **새 Workspace dialog** (`.workspace-dialog`) | Partial · [Modal Dialog](https://ui-pattern-atlas.pages.dev/en/patterns/modal-dialog). |
| Both · transient frame feedback | **Status toast** (`.status-line`); Main announcement (`.main-news`) | Match · [Toast](https://ui-pattern-atlas.pages.dev/en/patterns/toast) for the look; the live region is shared by every announcement. |
| Browser tab / address bar (not inside the page) | **Browser tab title** (`document.title`, `pageTitle`); **View URL** (`formatRoute` / `parseRoute`) | None for the title or shareable view fragment. |

## Conversation, composer, and shortcuts

| Where | Pivot name and current anchor | Atlas pattern and fit |
| --- | --- | --- |
| C1 · above Ticket transcript, a Ticket in flight | **Ticket head** (`.ticket-head`); **Ticket state chip** (`.ticket-status`) | None for the whole head. Partial · [Tag](https://ui-pattern-atlas.pages.dev/en/patterns/tag) for the short state label, not Atlas Badge's notification count. |
| C1 · in-flight Ticket only | **Stop Ticket** (`.ticket-stop`) and **inline stop confirmation** (`.ticket-stop-ask`, `중지` / `취소`) | [Button](https://ui-pattern-atlas.pages.dev/en/patterns/button) for the action. Partial · [Confirmation Dialog](https://ui-pattern-atlas.pages.dev/en/patterns/confirmation-dialog) for the second decision, but this is an inline group, not a dialog. |
| C2 · after the last transcript row, an ended Ticket only | **Ended Ticket summary**: **state chip** (`.ticket-status`), facts (`.ticket-facts`), **outcome** (`.ticket-outcome`) and **evidence disclosure** (`.ticket-evidence`) | Partial · [Description List](https://ui-pattern-atlas.pages.dev/en/patterns/description-list) for the facts, which are inline without a label/value grid. Match · [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure) for evidence. None for the combined summary. |
| D5 header / P1 with Main open, when running | **Stop Main** (`.stop-main`, `중지`), distinct from Stop Ticket and Jobs' Force stop | Match · [Button](https://ui-pattern-atlas.pages.dev/en/patterns/button). It is not a Send-to-Stop swap on the composer. |
| C2 · scroll area in Main, Ticket or All | **Transcript** (`.conv`, `.conv-scroller`, `.conv-rows`), **turn head** (`.turn-head`), **speaker mark** (`.speaker-mark`), assistant metadata (`.row-foot`) and All source tags (`.tag`) | Match · [Chat Interface](https://ui-pattern-atlas.pages.dev/en/patterns/chat-interface) for chronological turns and following the tail without stealing reading position; not every row is a bubble, and the speaker's own mark and colour tell the person's turns from Main's. [Tag](https://ui-pattern-atlas.pages.dev/en/patterns/tag) for source labels. No separate match for assistant metadata or the mixed All transcript. A live follow stream alone does not make the text Atlas [Streaming Text](https://ui-pattern-atlas.pages.dev/en/patterns/streaming-text). |
| C2 · above/over/below transcript rows | **Load earlier history** (`.conv-older`, `이전 기록 불러오기`), **Jump to latest** (`.conv-bottom`, `최신 기록으로 이동`), **working indicator** (`.conv-working`) | [Load More](https://ui-pattern-atlas.pages.dev/en/patterns/load-more) for the earlier batch, prepended rather than appended. [Chat Interface](https://ui-pattern-atlas.pages.dev/en/patterns/chat-interface) for the return-to-tail control (not Back to Top). Partial · [Thinking Indicator](https://ui-pattern-atlas.pages.dev/en/patterns/thinking-indicator): the dot/text can describe tool or Ticket work, not only answer generation. |
| C2 · when no rows can be shown | **Transcript placeholder** (`.placeholder`) | [Empty State](https://ui-pattern-atlas.pages.dev/en/patterns/empty-state) / [Error State](https://ui-pattern-atlas.pages.dev/en/patterns/error-state). None for the plain loading text; it is not a skeleton or spinner. |
| C2 · folded row in transcript | **Run steps** (`.steps`, `.steps-head`) | [Agent Steps](https://ui-pattern-atlas.pages.dev/en/patterns/agent-steps) + [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure). Pivot can pin the latest Progress tool card above the ordered steps. |
| C2 · inside a run / standalone thought | **Tool card** (`.tool`, `.tool-head`), **Read more**, **thought disclosure** (`.thought`, `.thought-head`) | [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure) and [Read More](https://ui-pattern-atlas.pages.dev/en/patterns/read-more). The tool card records a call; it is not Tool Approval. |
| C2 · among the conversation rows | **Report row** (`.row.report`, `.report-meta`, `.report-text`), **Report state chip** (`.chip`), **Report group** (`.report-group`, `.report-group-head`), **Report items** (`.report-item`, `.report-item-more`), ref (`.report-open`) and **question pointer** (`.report-pointer`) | None for Pivot's Report semantics; [Tag](https://ui-pattern-atlas.pages.dev/en/patterns/tag) is a visual candidate for the state chip, [Disclosure](https://ui-pattern-atlas.pages.dev/en/patterns/disclosure) for the group. Not a toast; it stays in the transcript. |
| C3 · above message field | **Waiting messages** (`.pending-dock`, `.pending-rows`), **message** (`.pending-row`, `.pending-label`, `.pending-text`), **Edit** (`.pending-edit`) and **Cancel** (`.pending-cancel`) | Queue and Steering share a list that scrolls after three rows. |
| C3 · below transcript | **Composer** (`.composer`, `.composer-frame`), **message field** (`.composer-input`), **destination label** (`.composer-label`), **Send** (`.composer-send`) and **send error** (`.composer-error`) | [Prompt Input](https://ui-pattern-atlas.pages.dev/en/patterns/prompt-input) for the whole composer; [Textarea](https://ui-pattern-atlas.pages.dev/en/patterns/textarea) for its growing field; [Icon Button](https://ui-pattern-atlas.pages.dev/en/patterns/icon-button) for Send. Pivot has neither an attachment control nor a Stop in Send's place. Send failure is only a partial [Inline Validation](https://ui-pattern-atlas.pages.dev/en/patterns/inline-validation) match: it reports a failed action, not necessarily invalid text. |
| C3 · over the composer, while the draft is `/` and a name | **Command menu** (`.command-menu`) | Match · [Slash Command Menu](https://ui-pattern-atlas.pages.dev/en/patterns/slash-command-menu) inside the [Prompt Input](https://ui-pattern-atlas.pages.dev/en/patterns/prompt-input), as T3 Code's composer menu and Pi's editor do. Not a [Command Palette](https://ui-pattern-atlas.pages.dev/en/patterns/command-palette): it reads only the start of the draft. |
| C2 · after the row that was newest when it ran | **Command line** (`.row.echo`) and **Stop** (`.echo-stop`) | None; it is local feedback in the transcript, not a message or a toast. It is gone on a reload. |
| C3 · Ticket and Report | **Destination chip** (`.target-chip`), **destination note** (`.composer-note`), Report ref (`.composer-ref`) | Partial · [Toggle Button](https://ui-pattern-atlas.pages.dev/en/patterns/toggle-button) / [Disabled Button](https://ui-pattern-atlas.pages.dev/en/patterns/disabled-button). This button routes the next message; it is not a filter or an AI context pill. |
| C3 · composer footer | **Composer model picker** (`.model-toggle`, `.model-picker`) and **thinking-level picker** (`.thinking-toggle`, `.thinking-picker`) in `.agent-bar` | [Model Picker](https://ui-pattern-atlas.pages.dev/en/patterns/model-picker) for the model; [Popover](https://ui-pattern-atlas.pages.dev/en/patterns/popover) for both overlays. The thinking-level picker chooses a value rather than running a [Dropdown Menu](https://ui-pattern-atlas.pages.dev/en/patterns/dropdown-menu) action. |
| Sidebar footer | [Usage page](#usage-page) (`button[aria-label="사용량"]`) | Host resources and AI models, above the workspace. |
| C3 · directly under composer | **Usage line** (`.usage`) | None for the inline metrics; [Tooltip](https://ui-pattern-atlas.pages.dev/en/patterns/tooltip) for the native hover detail only. Not a progress bar or the action status line. |
| C3 footer / over either shell | **keyboard shortcuts sheet** (`.shortcuts-sheet`) and **shortcut search** | [Keyboard Shortcuts Modal](https://ui-pattern-atlas.pages.dev/en/patterns/keyboard-shortcuts-modal) + [Search Field](https://ui-pattern-atlas.pages.dev/en/patterns/search-field) and [Empty State](https://ui-pattern-atlas.pages.dev/en/patterns/empty-state). Pivot opens it with Cmd/Ctrl+Shift+/, not Atlas's `?`; the composer carries no visible shortcut hint. |

## Usage page

Open **사용량** (the bar chart in the sidebar footer, in the left drawer on a phone). Back or Escape returns to the workspace. The usage line under each composer still describes that conversation.

- **Host resources** requests `GET /api/usage/host`. Each sample compares CPU counters about one second apart. Concurrent readers share a sample. Four seconds after a response the visible tab asks again. Switching tabs, hiding the document or closing the page cancels the browser request and timer. An active sample finishes once.
- Machine CPU is busy time divided by total time across logical CPUs. Memory in GiB is total minus free, which can include reclaimable caches. Pivot CPU is user plus system time divided by elapsed time. One busy core is 100%. Resident memory (RSS) is in MiB. Process metrics exclude children. Memory and local timestamps are taken at interval end.
- **AI models** requests `GET /api/usage/models?days=7`. Choose 1, 7 or 30 UTC days including today. Refresh to include newly stored measurements. The role filter acts on provider, model and role groups. Unlabelled records appear only under all roles.
- The page counts `pi.ai.request.duration` observations (including deferred polls), `pi.ai.tokens` by kind and `pi.ai.cost` in USD. Input excludes separately reported cache reads and writes. A dash marks missing or incomplete observations. Zero is a recorded value. An estimate cannot establish what a provider billed.
- Both routes use the server's person access checks. The model query combines completed daily summaries and indexed intervals for remaining dates. Above 50,000 matching rows the page asks for a shorter range. Expired intervals without summaries and recent measurements awaiting a flush can be missing. The usage CLI reads durable history in the instance time zone, so totals can differ.

## Settings and the job tab

| Where | Pivot name and current anchor | Atlas pattern and fit |
| --- | --- | --- |
| S1 · over either shell, Cmd/Ctrl+, or the sidebar footer's settings button | **Settings page** (`.settings-page`), **way back** (`.settings-back`), **Models section** and **Extensions section** | Match · [Settings Page](https://ui-pattern-atlas.pages.dev/en/patterns/settings-page) for a full-page settings surface; both sections are on one scrolling page, not tabs. |
| S1 · Models section | **Host model settings** (`.model-row`), `.model-select` controls | [Select](https://ui-pattern-atlas.pages.dev/en/patterns/select) for the controls; partial [Settings List](https://ui-pattern-atlas.pages.dev/en/patterns/settings-list) because controls edit in place. The Main row writes the same host Settings as Main's composer pickers. The Executor row changes the default for future runs, not a specific Ticket's conversation settings. |
| S1 · Extensions section | **Extension settings** (`.ext-row`), **enable switch** (`.ext-toggle`, `.ext-switch`), **scope options** (`.ext-scope`) | [Switch](https://ui-pattern-atlas.pages.dev/en/patterns/switch) for the on/off control (saving starts on press; effect can wait for the next process), [Segmented Control](https://ui-pattern-atlas.pages.dev/en/patterns/segmented-control) for scope, partial [Settings List](https://ui-pattern-atlas.pages.dev/en/patterns/settings-list) for the whole section. |
| S1 · above the rows | **Settings feedback** (`.ext-note`, `.ext-error`) | [Error State](https://ui-pattern-atlas.pages.dev/en/patterns/error-state) for failed reads; none for the shared inline save/apply feedback. Not a toast or the status line. |
| J1 · the right sidebar's second tab, opened from the sidebar foot or the palette | **Jobs pane** (`.jobs-pane`), **background jobs list** (`.job-row`), **Force stop job** (`.job-kill`) | Match · [Segmented Control](https://ui-pattern-atlas.pages.dev/en/patterns/segmented-control) for the two tabs' switches; partial [List](https://ui-pattern-atlas.pages.dev/en/patterns/list) for the rows; [Button](https://ui-pattern-atlas.pages.dev/en/patterns/button) for Force stop and [Empty State](https://ui-pattern-atlas.pages.dev/en/patterns/empty-state) for no jobs. A job here is a background command, not a Ticket. |

## Naming alignment proposals

These are choices for future wording, not changes to code, selectors, labels, or behavior.

| When someone says… | Prefer… | Why |
| --- | --- | --- |
| “Prompt Input” for the whole box, or “input” for any part | **Composer** for the whole form; **message field** for the textarea | Prompt Input is the Atlas counterpart; the Pivot composer also contains the model and thinking-level pickers, plus the destination chip on Tickets. |
| “Phone nav,” “hamburger,” or “menu” | **Phone tab bar**, then the **left drawer button** (Inbox and Tickets) or the **right drawer button** (Main); **작업** and **설정** live in the left drawer's foot | Two glyphs open different drawers. Neither opens bottom navigation. |
| “Ticket sidebar” on either device | **Ticket list** for the contents; the **left sidebar** on desktop or the **left drawer** on phone for the container | One shared list in two placements, beside the Inbox it switches with. |
| “Settings” or “models panel” without a location | **Settings page → Models**, **Main composer picker**, or **Ticket composer picker** | The settings page's Models and Main's composer share Main's persistent Settings; a Ticket's composer changes only that Ticket's settings. |
| “Health board” or “status bar” for any status text | **Health board summary** or **Health board entries**, **connection indicator**, **status toast**, or **usage line**; all but the toast and the usage line sit in the desktop's **status bar** (the phone's left drawer foot) | These show different data at different locations; the Health board itself is the observation surface behind the summary and entries. |
| “Tab title” or “open tab” | **Browser tab title**, **tab label**, or **utility panel tab**; use **view URL** for the shareable location | The URL names the view, not its placement; Main's centre tab is the same conversation as its sidebar. |
| “Stop” without a target | **Stop Main**, **Stop Ticket**, or **Force stop job**; **inline stop confirmation** for the Ticket's second step | They affect different work. The Ticket confirmation isn't a modal. |
