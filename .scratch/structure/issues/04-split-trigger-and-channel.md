# A surface declares a trigger, a channel, or both

Status: ready-for-agent
Type: task
Blocked by: 02

`extension-api`: `TriggerKind` (the inbound half, `start` plus the Thread hints) and `ChannelKind` (send, open a thread,
home channel) replace `MessengerExtension`; the 452-line `messenger-contract.ts` splits along the line Phase A drew
(~190 trigger, ~112 channel, the rest shared), and `fake-messenger.ts` splits with it. The Discord package returns both
for one entry. `rt.messenger` is deleted in the same change: one way to reach a channel.

## Done when

Both contract suites pass against the adapted fake; the Discord package runs as `provides: ["trigger","channel"]`; a
`verify-pivot` journey passes on the new contract.
