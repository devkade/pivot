# Models: fall back when a model stops answering

Status: needs-triage
Type: task

## Why

On 2026-11-19 (dev, `~/.pivot-dev`) the upstream for `opencodex/opencode-go/deepseek-v4.1-flash` stopped answering while the rest of the same proxy worked. Pivot waited on it for most of an hour with nobody told:

| time (KST) | what | evidence |
|---|---|---|
| 22:20 | A Discord message reaches Main; Main's turn asks deepseek-flash | `pi.ai.request` spans in `bot/state/telemetry.sqlite` |
| 22:20 → 22:40 | Every attempt ends after ~302 s with `Request timed out. Node.js fetch timed out waiting for response headers` | same spans, status `provider_error` |
| 22:33 | The console switches Main to `anthropic/claude-opus-5-5`; `config.json` is written and the host logs `reload applied` | file mtime 22:33:47, `pivot.out.log` |
| 22:33 → 22:40 | Main's turn keeps asking deepseek-flash; two messages from the console queue behind it | task 31093 checkpoint `attempt: 3, modelId: opencode-go/deepseek-v4.1-flash`; submissions 31098 and 31100 `queued` |
| 22:40:41 | Main answers on opus in 14 s, and opens Ticket `youtube-7e5c9921e258b873` | spans |
| 22:40 → 23:17+ | The Ticket's Executor, on deepseek-flash from `models.executor`, times out every ~301 s; still working at 23:22 | spans; `status` |
| 22:40 | `curl` to the same proxy: `zai/glm-5.3-flash` answers in 1 s, deepseek-flash nothing in 40 s | run by hand |

Three separate gaps:

1. **A dead model costs five minutes per attempt.** The timeout is undici's `headersTimeout` default (300 s), which pi-ai names in the error. Durable retries it (`settings.retry`, `maxRetries: 3` by default), and a host restart in the middle counts as a failed attempt rather than a fresh start.
2. **A change of model does not reach work in progress.** Durable's generation reads the agent's model when it prepares each attempt, but Main's conversation was only reconfigured by the reload, and a Ticket's Executor keeps the model its period's start phase set (`.scratch/console/issues/05`: "a Ticket's period sets its model at its start phase"). Switching `models.executor` helps only new Tickets.
3. **Nothing switches on its own, and nothing tells the person.** The Ticket worked for 40 minutes with no output while another model on the same proxy was answering.

## What Ultimate does (`~/src/lab/ultimate` at 75d8f498)

Ultimate falls back for a missing **login**, not for a model that stops answering:

- `extensions/models/fallback.ts` runs in a patched `beforeInput` hook of `GenerationTask` (`server.ts`, the `hook(GenerationTask, { beforeInput })` at the end), so typed input, deliveries and queued follow-ups all pass through it before a run's first request.
- It switches only on certain evidence: the provider is registered, the availability snapshot lacks the login, and a fresh `checkAuth` (5 s timeout) agrees. A pending, failed or timed-out check keeps the model.
- The replacement order is fixed: the same model id on another provider with a login (`same`) → the model the agent's definition pins (`pin`, through the `models.pin` extension point in `api.ts`) → the configured default (`default`). Never "whatever model is first".
- A subscription login is replaced only by another subscription (`usesSubscriptionNotPerToken`), so a fallback never silently moves spending to a pay-per-token key; without one it keeps the model and asks the person once (`reason: 'none'`, de-duplicated by `newestFallbackAlreadyAsksUser`).
- Every switch writes one `models.fallback` entry `{ from, to?, reason }`, which the page draws as a card (pick another, log in) and the model reads as one line ("Model X has no login here; this conversation now runs on Y"). The thinking level is clamped to the new model.
- A run already under way is not switched: it fails once, and the watchdog's card names the provider.
- Provider health (`extensions/health/README.md`) classifies every response: auth fails at once, capacity (429/529) never marks a provider failing, transient failures (timeouts) mark it failing at the third in a row or at one five minutes into a streak.

## Proposal for Pivot

- **A fallback list per role** in `config.json`, e.g. `models.executorFallback: [{ provider, model }, ...]` and the same for Main, editable from the Models view (`01`). Ultimate's `same → pin → default` order, read as Pivot's: the same model id on another provider, then the role's listed fallbacks in order, then nothing. Never the first model in the catalogue.
- **Switch on evidence, not on one failure.** Count the role's recent `provider_error` and timeout results the way Ultimate's health counts transient failures (third in a row, or one five minutes into a streak); capacity errors do not count. The switch happens before the next attempt, in a `beforeRequest`-time decision or a `beforeInput` hook as Ultimate does, and moves the conversation's own model so a reopen keeps it. For a Ticket it moves that Ticket's Executor conversation, not `models.executor`.
- **Make the switch visible.** One entry in the conversation (`pivot.model-fallback { from, to, reason }`), one line Main or the Executor reads, and a line in the Ticket's thread through the existing interim report path, so the person hears "deepseek-flash stopped answering, switched to glm-5.3-flash".
- **Shorter wait for headers.** Five minutes per attempt is the transport's default, not a choice. A shorter headers timeout (a count of seconds in `runtime`, with its default in the schema and a row in `docs/environments.md`) bounds what a dead upstream costs. A long thinking model streams headers early, so this does not cut slow answers short; measure before picking the number.
- **Off by default, byte for byte.** No fallback list means today's behaviour, with a test that says so.

## Open questions

- Which hook: Durable's `beforeRequest` cannot change the model (it returns messages only); Ultimate patched Durable for a transactional `beforeInput`. Does Pivot take the same patch, reconfigure the conversation from outside between attempts, or ask upstream for a model-choosing hook?
- Does a fallback for the Executor need the person's consent when the fallback costs money and the original did not (Ultimate's subscription rule)?
- Should the switch also reach Main's turn already in progress (as on 22:33 → 22:40), or only the next attempt?
- Also seen that evening, not this issue: a save in the dev checkout swaps the host, and the swap aborts the model request in flight (the `aborted` spans at 22:33, 22:46, 22:50). That is the supervisor working as designed, but an editing session on a dev checkout that a Ticket is running on costs that Ticket its attempts.
