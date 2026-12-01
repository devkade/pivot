# Roll back a failed activation

The rollback case in [`scripts/pivot.test.ts`](../../../../scripts/pivot.test.ts) first makes the new release fail offline config validation. The old service starts again with its original settings and unchanged database. A second candidate writes a row to SQLite but never reports readiness. The test asserts that the previous symlink and settings are restored, the old service is bootstrapped again, and the candidate's write is absent from both the restored database and its backup. A successful exit alone is not evidence of these safeguards.
