import { DatabaseSync } from "node:sqlite";

// A second process that holds the database as a running Pivot does: WAL mode, committed data that no checkpoint has moved
// into the main file yet, and a write transaction left open. It prints READY once it holds the write lock and rolls the
// open transaction back when its stdin closes.
const db = new DatabaseSync(process.argv[2]!);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA wal_autocheckpoint = 0");
db.exec("CREATE TABLE IF NOT EXISTS hold_scratch (x INTEGER)");
db.exec("INSERT INTO hold_scratch VALUES (1)");
db.exec("BEGIN IMMEDIATE");
db.exec("INSERT INTO hold_scratch VALUES (2)");
console.log("READY");
process.stdin.resume();
process.stdin.on("end", () => {
  db.exec("ROLLBACK");
  db.close();
});
