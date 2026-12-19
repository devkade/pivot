Read Main's durable decision ledger: pending and answered requests and active approvals by default, each with its id, state, source, scope, resulting action and age; pass `all: true` for the full history including used and revoked approvals and approved, denied, withdrawn or revoked decisions.

Each page shows up to 32 records. Follow the `read_decisions` call at the end of each page with its `cursor` and `all` values until no continuation remains for a complete list.

Call it when the person asks what is pending, what they already approved, what an approval covers or what is still outstanding, and when you are about to act on an earlier approval. Never rebuild the ledger from memory: a compaction or `/clear` can remove your copy, while the records stay here. Pending and answered requests are not approvals; only an active approval whose scope covers the exact action may be used with `decide use`.
