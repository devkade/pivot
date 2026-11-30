# Refuse unsafe activations

[`scripts/pivot.test.ts`](../../../../scripts/pivot.test.ts) rejects invalid arguments, instance overrides, installs over a checkout, a mismatched LaunchAgent, moved tags, a bad archive checksum, and an archive from the wrong commit. Integrity failures must leave the active link, config, and service unchanged. A mismatched service may leave a validated release staged but must not stop or reconfigure that service.
