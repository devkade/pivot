# e2e suites run on the fake channel; the messenger has its own suite

Status: ready-for-agent
Type: task

## What

Nearly every e2e suite boots the real `@pivot/extension-messenger` over a fake Discord transport as its channel
(`evidence-layers.md` section 2), so a change to the messenger must run all of e2e (35.8 s) and the messenger's
behaviour is tested many times over through scenarios about something else. Move the suites that are not about Discord
onto the trigger and channel fakes of `@pivot/extension-api/testing` (they satisfy the same contracts, issue 04), keep
one e2e suite that boots the real messenger through the host (catch-up, reconnect, the ack and the result in a
thread), and add an `e2e-affected` rule mapping `extensions/messenger/**` to that suite.

## Done when

`node scripts/e2e-affected.ts --list` for a messenger source path selects only the messenger suite; the full e2e still
passes with the same number of scenarios minus none (each moved suite keeps its assertions); the messenger's contract
tests (`contract.test.ts`) and its e2e suite both fail if the messenger's `send` is broken (checked by hand once, noted).
