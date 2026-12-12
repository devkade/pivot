export { makeAssignment, makeTrigger } from "./builders.ts";
export { createFakeHostServices } from "./fake-services.ts";
export type { FakeHostServicesOptions } from "./fake-services.ts";
export { createMemoryCursors, createMemoryStore, deferred, registerContract } from "./contract.ts";
export type { ContractCase, Deferred, MemoryCursors, MemoryStore } from "./contract.ts";
/** A Source context a test can drive, and what its extension kept or handed to a Ticket. */
export { createFakeSourceContext } from "./fake-source-context.ts";
/** The store contract both implementations run, so a double cannot pass where the core refuses. */
export { NEWER_FORMAT, storeContractCases } from "./store-contract.ts";
/** What a Source extension owes the core: a start that resolves, one Trigger per due, one id per due, a loop that stops. */
export { runSourceContract } from "./source-contract.ts";
/** One opened store, and the way to open it again after its holder restarts. */
export type { StoreHarness } from "./store-contract.ts";
/** One started Source, with the clock it was built with and what the core took from it. */
export type { SourceHarness } from "./source-contract.ts";
/** What a test sees of a Source context it built, and what that Source handed to a Ticket. */
export type { FakeSourceContext, FakeSourceContextOptions, HandedTrigger } from "./fake-source-context.ts";
export {
  createFakeExecutor,
  createFakeExecutorAdapter,
  createFakeExecutorConversation,
  createFakePaneDriver,
  createFakePaneDriverAdapter,
  createMemoryClaimStore,
} from "./fake-executor.ts";
export type { FakeExecutor, FakePaneDriver, FakeSubmission } from "./fake-executor.ts";
export type { ExecutorContractAdapter, ExecutorDriver, MakeExecutorAdapter, ReportDraft, ScriptOptions } from "./executor-adapter.ts";
export { createFakeMessenger, createFakeMessengerAdapter, FAKE_LOOKUP_SKEW_MS } from "./fake-messenger.ts";
export type { FakeMessenger, FakeMessengerOptions, FakePost, SentMessage } from "./fake-messenger.ts";
export { executorContractCases, runExecutorContract } from "./executor-contract.ts";
export { createFakeAgent, createFakeAgentAdapter } from "./fake-agent.ts";
export type { FakeAgentOptions } from "./fake-agent.ts";
export { createFakeWebhook, createFakeWebhookAdapter, FAKE_WEBHOOK_SECRET } from "./fake-webhook.ts";
export type { FakeWebhook, FakeWebhookOptions } from "./fake-webhook.ts";
export { agentContractCases, runAgentContract } from "./agent-contract.ts";
export type { AgentContractAdapter, MakeAgentAdapter } from "./agent-contract.ts";
export { webhookContractCases, runWebhookContract } from "./webhook-contract.ts";
export type { MakeWebhookAdapter, WebhookContractAdapter, WebhookDriver } from "./webhook-contract.ts";
export { triggerContractCases, runTriggerContract } from "./trigger-contract.ts";
export type { MakeTriggerAdapter, TriggerContractAdapter, TriggerDriver } from "./trigger-contract.ts";
export { channelContractCases, runChannelContract } from "./channel-contract.ts";
export type { MakeChannelAdapter, ChannelContractAdapter, ChannelDriver } from "./channel-contract.ts";
export type { MakeSurfaceAdapter, SurfaceContractAdapter, SurfaceContractExtension, SurfaceDriver } from "./surface-driver.ts";
export { changeSignal, WAIT_MS, waitForValue, waitUntil, within } from "./wait.ts";
export type { ChangeSignal, WaitOptions } from "./wait.ts";
