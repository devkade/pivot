# Refuse unsafe activations

`scripts/pivot.test.ts`: integrity failures must leave the active link, config, and service unchanged. A mismatched service may leave a validated release staged but must not stop or reconfigure that service.
