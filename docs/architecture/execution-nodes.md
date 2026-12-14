# Milestone 2 — execution nodes

**Proposed architecture.** Keep the built-in Executor as the default. Let a person choose an Executor such as Pi or Claude Code once, then place its work on any eligible computer. Start with one local Pi session. A second computer adds a connection to the same protocol. No deployment listener, remote access or migration is enabled. The [fault lab](#local-fault-lab) exercises a subset in disposable processes.

[Boundaries](#ownership) · [Protocol](#execution-protocol) · [Security](#trust-and-authority) · [Recovery](#recovery-and-capacity) · [Operations](#operations) · [Phases](#delivery-phases) · [Decisions](#decisions-before-enabling-remote-execution)

## Ownership

An **Executor** identifies how to run a Ticket. A **node** is a supervised service on a computer that can run one or more approved runtimes. A **placement** records where one Assignment runs, with a generation that changes when ownership changes. A Ticket keeps its Executor ID across placements. A node ID survives a rename or a change of network address.

```mermaid
flowchart LR
  U[Console and channels] -->|input, answers, stop| K[Core]
  M[Main] -->|request an Executor| K
  K -->|only writer| D[(Central Ticket store)]
  K -->|executor/1 calls| H[Host connection adapter]
  H -->|local IPC| L[Local node]
  R[Remote node] -->|outbound authenticated link| H
  L -->|launch| A[Ticket sandbox]
  R -->|launch| B[Ticket sandbox]
  A -->|events and artifacts| L
  B -->|events and artifacts| R
  L -->|acknowledged events| H
  H -->|validated reports| K
```

The remote link is bidirectional once connected. Core alone owns Ticket transitions, admission, open questions, approvals, the outbox and the central SQLite writer. Main can explain and coordinate. Reading recorded status, answering an existing question and stopping work must remain possible while Main waits for a model. Leave Console serving, messenger delivery and schedule ownership in place for this milestone.

Run the node under a supervisor independent of the replaceable Host. Store its session handles and delivery journal outside the checkout and outside the agent's writable space. A Host replacement reconnects to that service. Chord can carry typed calls and cancellation. Its [default workers](https://github.com/earendil-works/pi/blob/fa0710b1d1fdf520018e1dd939c512b2692795d0/packages/chord/src/node/workers/README.md) shut down on parent disconnect and their default fork inherits the parent environment. If used, put their parent in the node service, scrub its environment and verify the optional build dependencies in the release archive. A local socket suffices for the first transport.

**Deferred.** Automatic Core failover, concurrent central writers, live migration of arbitrary CLI processes and general remote shells are out of scope. Nodes address a stable service identity, keep the last accepted owner generation and reconnect without a machine-specific database path. Central records refer to portable repository and artifact IDs. A later Core move must prove exclusive ownership and recover the central records before issuing commands. A second computer must never open the live SQLite file over a network share.

## Execution protocol

Preserve [executor/1](../../packages/extension-api/src/extension.ts) and the [extension design rules](extension-points.md). The first external Executor omits `agentProfile`. Its trusted Host adapter translates `start`, `deliver`, `stop` and `reconcile` into the proposed private `execution/1` messages. Keep CLI flags, SDK objects and worker topology inside adapters. Share a new public capability only after two runtimes and a hypothetical third demonstrate the same need. Existing Executors keep their selection, settings and call signatures.

### Placement

1. Register the local node through the same handshake as later remote nodes. Advertise supported protocol versions, runtime IDs and versions, OS, toolchains, isolation mechanisms, capacity and optional features such as images, steering, session export and usage. Authenticate before accepting inventory. Treat claims as hints subject to operator policy.
2. Intersect the requested Executor and required capabilities with approved nodes, repository access, credential availability, sandbox policy, runtime version and free slots. Respect Core's `maxSessions` across nodes and reserve a slot on the chosen node. A stale inventory can yield a refusal. Retry placement only after a definite refusal before launch. Preserve the current session-limit failure for legacy entries.
3. Prefer an existing compatible session, then a prepared checkout and available capacity. Resolve ties deterministically. With no eligible node, show the missing requirement and allow cancellation. Never silently switch provider, Executor or security level. A waiting placement must not consume a running slot.
4. Record the node and generation before dispatch. Show the Executor separately from the current computer. Maintain one active execution authority per Assignment. A new Ticket can use another computer immediately. Moving active work requires the transfer checks below.

### Messages and acknowledgements

After the node handshake, each Ticket message carries a negotiated version, service identity, owner generation, Ticket ID, Assignment number, execution generation and message ID. The owner generation identifies the active Core. The execution generation identifies the placement. A Host swap changes only the former. Resend a pending command under the new authenticated owner with its original message ID and unchanged operation. Bind these to the authenticated connection and the stored assignment. Validate schema, size and state before accepting a message. The node cannot choose another Ticket by editing a payload. Use monotonic sequence numbers per direction and execution, with acknowledgements of contiguous committed messages. A duplicate ID with a different payload is a protocol error.

| Exchange | Data | Receiver responsibility |
| --- | --- | --- |
| `hello` / `welcome` | Node identity, fresh challenge, inventory, supported versions, last cursors | Authenticate both ends, choose versions and limits, reconcile before dispatch |
| `start` / `started` | Assignment reason, brief, first brief when needed, images, report language, runtime, repository ID, base SHA, limits, expiring grants | Journal the request before launch. Acknowledge start once the session is running. Preserve its opaque handle |
| `deliver` / `accepted` | Stable `Delivery.key`, ordered text and images, `steer` or `followUp` | Persist once. Distinguish queued, applied and refused input. Explain unsupported steering before applying a fallback |
| `progress` / `report` | Event ID, sequence, state, summary, ordered body, evidence, structured fields | Validate in Core, commit state and relay together, acknowledge with recorded result or actionable rejection |
| `answer` | Core question ID, original runtime request ID, answer key and value | Match the open request and resume once. Reject stale, withdrawn or cross-session responses |
| `artifact` / `stored` | Relative name, content type, byte count, digest, transfer ID | Verify staged bytes before exposing a Ticket reference. Resume partial transfers by verified offset |
| `stop` / `stopped` | Target generation and cancellation ID | Fence new effects, abort work, terminate descendants, confirm release. Repeated stop returns the same outcome |
| `heartbeat` / `reconcile` | Peer generation, active executions, last committed cursors, health and capacity | Renew only authorized work. Replay gaps and retire orphaned sessions after verifying ownership |

```mermaid
sequenceDiagram
  participant C as Core
  participant N as Node
  participant A as Runtime
  participant U as Person
  C->>C: Commit placement and pending start
  C->>N: Start Assignment with stable ID
  N->>N: Reserve and journal
  N->>A: Start or attach to known session
  N-->>C: Started and session reference
  A->>N: Request a decision
  N->>C: Report with question context
  C->>U: Persist and present question ID
  U->>C: Answer that question
  C->>N: Deliver answer with stable key
  N->>A: Resolve original request
  A->>N: Completion and files
  N->>C: Verified artifacts then report
  C->>C: Validate, run completion gate and commit
  C-->>N: Recorded outcome or correction needed
```

A reconnect reuses the Assignment number. A person's later resume or retry uses the [existing Assignment rules](../../packages/core/src/assignment.ts). A nonblocking question permits unrelated work. A blocking question parks the session with its request ID. If the session loses that request, surface the loss and require a fresh decision. An answer to a design question cannot authorize a command.

### Reports and runtime adapters

Align with [feat/report](https://github.com/devkade/pivot/tree/feat/report) and its [proposed types](https://github.com/devkade/pivot/blob/8636b76f/packages/extension-api/src/report.ts#L187-L267). That revision selects structured presentation for the built-in Executor. Negotiate it explicitly for new external entries and keep the legacy reader. Use the same Core validators for tool and external writers. Never infer completion from process exit or final assistant prose.

- `question/1` supplies goal, progress, issue, evidence and recommendation alongside a question or interview. Preserve option trade-offs, blocking state and withdrawals. Core assigns IDs and routes the same decision to Main and Console.
- `completion/1` supplies kind, issue, cause, observations with source and literal output, decision and limits. Preserve kind-specific previews, alternatives and steps, ordered body and work metadata. Distinguish reported checks from independently observed checks. A rejected completion returns the reason to the same session. Unsupported mandatory checks prevent placement.
- Keep the existing Core completion gate authoritative. For remote work, bind checks to the exact returned tree digest in a trusted verifier. Never run a node-supplied command on the Host. Until verification is available, reject remote Tickets requiring that check.

| Adapter | Session and input | Boundaries to verify |
| --- | --- | --- |
| Pi RPC | `prompt`, `steer`, `follow_up`, `abort`, dedicated session directory and a small reporting extension | Bind RPC dialog IDs to questions. `agent_settled` means idle. TUI-only renderers cannot run here |
| Claude Code | Headless structured streams, session ID, resume and a narrowly scoped reporting tool over MCP | Verify permission prompts, actual steering order and usage before advertising them. Keep provider login on the node |
| Built-in Durable | Preserve the current Core conversation path initially. Later move the Ticket conversation, tools and self-check behind a node adapter | Keep Ticket decisions central. Test compaction, images, subagents, recovery, tool history and cost parity before opting in. Finish existing conversations on their original path |

## Trust and authority

Trust the active Core and its configured verifier. Treat node reports, repository contents, extensions, CLI output, dependency installation and uploaded files as untrusted inputs. A compromised node can lie about its work or expose data already entrusted to it. A signature proves origin only. Keep sensitive repositories off nodes that cannot be trusted with their contents.

| Threat | Prevention and containment | Required negative case |
| --- | --- | --- |
| Network attacker or stolen enrollment code | Private ingress, mutual authentication, single-use enrollment, replay checks and expiry | Wrong service, reused challenge, expired certificate and replayed start produce no launch |
| Compromised node | Per-node identity, per-execution grants, central policy and revocation. No DB, administration or arbitrary Host RPC | Forged Ticket ID, stale generation and another node's artifact are rejected and audited |
| Malicious extension or checkout | Sandbox the entire runtime before import or setup. Restrict processes, mounts, credentials and egress | Parent or symlink escape, unauthorized child and access to another Ticket or Host secret fail |
| Forged report or exhausted receiver | Bound frames, decoded sizes, concurrency and storage. Treat text as data. Verify outputs independently | Invalid report, missing artifact, oversized stream and forged approval cannot complete a Ticket |

### Enrollment and transport

- Local only by default. Use a socket in a private directory, verify peer credentials and require a node-specific credential unavailable to the runtime. A same-user socket alone cannot isolate an untrusted agent.
- For remote mode use a dedicated private endpoint over the approved tailnet. Restrict peers and port with tailnet policy. Keep it separate from the public Console route. Use mutually authenticated TLS with pinned service trust and unique node keys even inside the encrypted network. Never accept a host name, source IP or browser cookie as node identity.
- An operator approves the node fingerprint and allowed repositories out of band. Exchange a short-lived, single-use enrollment code bound to the intended key for a renewable identity. Store private keys in a node-local protected credential store. Rotate with bounded overlap, reject revoked keys on reconnect and terminate established sessions on revocation. Deny new work if authorization cannot be refreshed.
- Give each execution an expiring grant limited to node, generation, repository, runtime, allowed operations, output limits and destinations. Resolve credential references locally. Avoid forwarding Host environment, SSH agent, browser sessions, shared home or long-lived repository tokens. Separate fetch and publish rights. Require independent approval for push, deploy or other irreversible effects.

### Workspaces, commands and artifacts

[Placement today](../../packages/core/src/ticket-task.ts) prepares the repository for a profile-backed conversation. A profile-less Executor receives a Ticket directory. Resolve a portable workspace specification before either external launch. The node prepares a dedicated worktree or clone and verifies the exact base commit. Do not fall back to a different repository if preparation fails.

Prefer a fresh clone from an approved Git remote for another computer. Transfer uncommitted changes only as explicitly selected, bounded patches or bundles with an expected base and digest. Return a commit or patch plus an artifact manifest. A shared writable checkout risks cross-Ticket edits, host-specific paths and lock loss on disconnect. Never share a live Git index or grant broad writes to the common Git directory.

A working directory sets relative path resolution. In a local probe an ordinary write to a parent path succeeded even with a path-filtering hook. Run the runtime and descendants under a restricted OS identity, sandbox, container or VM. Mount only the assigned writable tree and private temporary storage. Keep node control sockets, other Tickets, the journal, common Git metadata and host services inaccessible. Enforce CPU, memory, process, disk and wall-time limits. Deny network by default and allow only necessary destinations. A node that cannot enforce the requested policy is ineligible.

Start a locally configured executable with validated arguments and a minimal environment. No shell command strings supplied by the network control protocol. Shell tools inside an authorized sandbox have only that sandbox's rights. Bind approvals to the operation, target, digest, generation and expiry. Never reuse a permit after arguments change.

Receive files into a private staging area. Refuse absolute paths, traversal, links, devices, collisions, size mismatches and unsupported types. Verify the digest and ownership before atomic publication. Serve through existing Ticket access checks. Treat active content as untrusted. Keep acknowledged artifacts through the configured retention period and clean partial uploads after expiry. Never follow a node-supplied URL from the Host.

## Recovery and capacity

Core commits each state transition and outgoing intent together. The node records receipt before dispatch, keeps a persistent mapping to runtime sessions and retains unacknowledged events. The receiver stores its deduplication result and resulting state together. Keep keys at least through the replay window. If a peer is older than that window require reconciliation before accepting new traffic. The existing [claim store](../../packages/core/src/claim-store.ts) holds evidence for an Assignment and cannot replace a delivery journal.

| Failure point | Safe outcome |
| --- | --- |
| Lost acknowledgement after commit | Resend the same ID and return the recorded result. No second launch, question, delivery or relay |
| Crash between CLI submission and recording acceptance | Query the session or external receipt. If the effect is uncertain, pause and expose the uncertainty. Never blindly resend a side effect |
| Partition or sleeping computer | Mark disconnected and retain last contact. Keep pending commands ordered. Stop new side effects at grant expiry. Reconnect with cursors before renewal |
| Stop races with final report | Core orders both in one authority. After cancellation wins, reject late completion. Show stop pending until termination is confirmed. Quarantine an unreachable execution |
| Node lost | Revoke grants and verify prior execution is fenced. Transfer only verified changes and compatible checkpoints. If a session cannot move, disclose a new session and require a decision for uncertain work |
| Host swap | Pause admission, commit outstanding writes and release the single writer. New owner reconciles before dispatch. Long-running external work survives independently |
| Incompatible upgrade | Refuse new assignments on unmatched protocol or required features. Preserve old readers and pin active adapters until drained. Never downgrade permissions or report requirements |

**Deployment limits remain open.** Use elapsed time that includes sleep and revalidate before acting after wake. Heartbeats indicate connectivity only. Bound handshake and stop acknowledgement separately. Escalate locally when stop confirmation times out. Randomize reconnect delays and cap them below the renewal window. Loss of contact cannot prove an earlier process stopped.

### Local fault lab

Run `node scripts/execution-node/run.mjs` from a development checkout on macOS with the workspace installed, Git, OpenSSL supporting `-addext`, and `sandbox-exec` available. The default binds ephemeral loopback ports only. Optional `--tailnet` adds a latency probe on the computer's own private Tailscale address. It requires a running local Tailscale client. It does not exercise another machine or an inter-device route. The script creates short-lived certificates, SQLite files and detached disposable Git worktrees under the checkout's ignored scratch directory. It removes them on normal or handled exit. Remove the specific abandoned fixture and its keys after a forced termination.

The [runner](../../scripts/execution-node/run.mjs) launches two successive Pivot Core processes using the repository harness, a single-Assignment HTTPS node and a sandboxed Pi RPC child. The model responses are scripted offline. Pi executes its real write tool. Core commits a question, closes, reopens the same SQLite database and accepts the answer twice under one Trigger ID. The adapter verifies the returned file digest. The run requires one Assignment and one call per expected write. A loopback TCP relay drops the first response during a tool round. A separate process watches the child so a killed network process cannot leave it waiting indefinitely.

[Lab limits](../../scripts/execution-node/link.ts) use 250 ms heartbeats, suspect after four missed intervals and expire after 6 s. Calibration saw a slowest fresh mutual TLS round trip of 167.3 ms and a Core reopen taking 3.292 s. One second allows several missed probes. A 3 s lease would have expired during that reopen, so the lab doubles it. These accelerated settings replace the original untested 10 s and 60 s experiment proposal. Measure again on distinct machines under load, suspend and packet loss before selecting deployment limits.

Two local runs with these settings gave the following elapsed milliseconds. Detection starts at the injected fault or last successful renewal. Recovery starts at detection except for Core, where both values start after the first process exits.

| Fault | Run A | Run B | Observed outcome |
| --- | --- | --- | --- |
| Core reopen, then completion | 3292 / 3462 | 1016 / 1303 | Same Pi session and one Assignment |
| TCP cut, then replay | 1003 / 11 | 1009 / 9 | Two distinct inputs, no repeated write |
| Withheld heartbeat, then renewal | 1006 / 7 | 1000 / 16 | Live tool round continues |
| Lease to confirmed exit, then stale rejection | 6238 / 8 | 6059 / 19 | First file remains, interrupted work stays fenced |
| Node killed after write, then journal reopened | 43 / 213 | 8 / 195 | One write. Uncertain result requires reconciliation |
| Unsupported version, then valid heartbeat | 10 / 7 | 6 / 5 | Rejected before launch |
| Repeated delivery, repeated start | 15 / 8 | 6 / 4 | Cached outcomes, no repeated input |

An uncredentialed client, an unrelated client key and an untrusted server certificate fail the TLS exchange. The lab rejects mismatched assignments and conflicting command keys, checks that a synthetic environment secret is absent, and observes `EPERM` reading the node key and writing a parent path. Its local audit includes refusals, starts, denied writes, deliveries and terminal fences. Treat the audit as local evidence only.

Limits of this slice include one pinned peer, a test-only inbound listener, sequential text input, tiny fixed artifacts and the existing external report contract. A process restart during the gap between a question commit and its claim is still untested. There is no general report outbox, credential rotation, cross-machine migration, end-to-end Supervisor swap or proof against hostile native code. A lost session stops at uncertainty. Do not enable remote execution on this evidence alone.

Bound per-node sessions, per-Ticket queues, outstanding bytes, artifact storage and retry budgets. Reserve room for stop and acknowledgements. Coalesce replaceable progress and throttle file transfers before rejecting new starts. Never drop a decision, answer or final report. When durable space runs out, halt admission and show the cause. Keep a bounded local spool while offline. Require a verified checkpoint before pruning it.

Coordinate with [handover #682](https://github.com/devkade/pivot/pull/682). A full idle barrier would still wait for a remote working Ticket. Separate the handover of committed calls and writes from waiting for a whole run to finish. Preserve the stronger barrier for incompatible in-process changes. Rehearse a lost acknowledgement during release and a failed candidate returning to the previous owner. Negotiate protocol and report versions independently of stored schema versions. Test both adjacent upgrade directions before rollout.

## Operations

1. **Set up locally.** Install a reviewed runtime and reporting adapter. Start the independent node with remote ingress disabled. Validate the executable, sandbox, credentials and repository policy. Enable the optional Executor explicitly. Run a disposable Ticket through a question, file transfer and accepted completion, then a separate cancellation. Confirm the built-in path still works with the node offline.
2. **Add a computer.** Enroll and approve its identity, then verify transport, capabilities, limits, runtime version and workspace isolation. Try a denied operation before routing real work. Allow only the intended repositories. Verify reconnection after sleep and independent Host restart.
3. **Monitor.** Show Executor, current node, negotiated version, last contact, queue reason, last committed report and pending stop separately. Correlate traces by service, Ticket, Assignment, execution generation, node, session reference and message ID. Track queue time, time to first response, reconnects, duplicate refusals, cancellation latency, CPU, RSS, disk pressure, artifact bytes and usage. Record cumulative token counters as deltas per session. Mark absent cost as unknown.
4. **Audit.** Centrally record enrollment, revocation, placement, policy decisions, commands by category, approvals, transfer digests, rejection reasons and owner changes. Include actor, timestamp and correlation IDs. Restrict access and retention. Exclude brief contents, credentials, raw arguments, file bodies and private model traces. Keep audit records separate from lossy diagnostics. Align event names and privacy tests with [feat/qa](https://github.com/devkade/pivot/tree/feat/qa) when its observation contract is available.
5. **Remove a node.** Disable placement, drain or explicitly stop active work, reconcile final events and revoke its identity and grants. For suspected compromise revoke first, isolate the node, rotate exposed credentials and distrust unverified outputs. Preserve audit evidence. Never assign uncertain work elsewhere automatically.
6. **Roll back.** Stop new external placements and return new Tickets to the built-in default. Keep existing placements visible until drained or explicitly resolved. Roll back the adapter and node only to compatible readers. Preserve journals and artifacts. Before any one-way storage migration require a backup, zero open Tickets and a tested restore. Never restore an older writer while another still holds authority.

## Delivery phases

Each row is a proposed branch. Put transport translation in a proposed `external-executor` extension and the supervised service and runtime adapters in a proposed `execution-node` package. Review [Host composition](../../packages/host/src/compose.ts), [workspace preparation](../../packages/host/src/workspace.ts), [delivery](../../packages/core/src/deliver.ts), [report acceptance](../../packages/core/src/report.ts) and the [Ticket header](../../packages/console/src/parts/ticket-head.tsx) at their respective boundaries. Track actual delivery in issues and reviews. No phase grants deployment or merge authority.

| Phase | Branch | Scope (files or areas) | Depends on | Done when | Main risk |
| --- | --- | --- | --- | --- | --- |
| 1 Local Pi | `feat/local-pi-executor` | External Executor extension, node service, Pi RPC adapter, Host compose and workspace, Core report | [Host composition #669](https://github.com/devkade/pivot/pull/669), agreed report schema | One local Pi Ticket answers a question, returns a verified file and completes. A second stops. No remote port | Mistaking a cwd for confinement |
| 2 Recovery | `feat/executor-reconnect` | Core assignment, delivery, report and stop, node journal, Host handover tests | 1, [#682](https://github.com/devkade/pivot/pull/682) behavior | Kill at each acknowledgement boundary. One effect or explicit uncertainty. Host swap preserves the session | Replaying an external effect |
| 3 Runtime parity | `feat/executor-runtimes` | Claude adapter, extension API contract tests, reporting bridge | 2, [feat/report](https://github.com/devkade/pivot/tree/feat/report) | Pi, Claude and a hypothetical third pass the same contract. Existing entries retain behavior | Different permission and steering semantics |
| 4 Placement and visibility | `feat/executor-placement` | Core executors and Ticket view, Host inventory, Console Ticket header, telemetry | 3, observation review with [feat/qa](https://github.com/devkade/pivot/tree/feat/qa) | Capacity race, denied placement, offline state and stop pending visible. Trace joins verified without secrets | Stale inventory or leaked telemetry |
| 5 Built-in adapter | `feat/durable-execution-node` | Core built-in Executor, Ticket task and context, node Durable adapter | 4 | Local parity for tools, reports, recovery, usage and existing conversations. Opt-in rollback rehearsed | Divided conversation ownership |
| 6 Additional computers | `feat/remote-execution-node` | Host identity and private endpoint, node transport, workspace transfer, Console enrollment | 5, security decisions below | Same Executor ID runs on two eligible computers. Test partition, revocation, version skew, artifact tampering and transfer | Stale authority after disconnect |

For each phase verify development and installed release behavior, explicit disablement, rollback and a real Ticket on a non-production instance. Run negative cases with disposable credentials and synthetic data. Keep the remote endpoint off until the security review and failure drills pass. No automatic switch of existing Tickets.

## Decisions before enabling remote execution

| Owner decision | Recommended starting policy | Consequence |
| --- | --- | --- |
| Which computers may see source and model inputs? | Explicitly approved personal nodes per repository | A new node receives no work until approved |
| Which isolation level is sufficient? | Require verified OS confinement for local tools and a disposable VM for untrusted code | Some native tools may need a dedicated eligible machine |
| What may continue offline? | Allow bounded local work only while authority is valid. Require live approval for publishing | A partition can delay delivery without duplicating a publish |
| How should sessions move? | Reattach first. Allow a disclosed fresh session from verified state after fencing | No promise of seamless migration for opaque CLI histories |
| Who pays and how long is data kept? | Set per-node budgets, artifact retention and audit access before enrollment | Unpriced providers and storage exhaustion need explicit policy |

A later decision can locate Core on another computer. This milestone only preserves the ability to reconnect to a new exclusive owner.
