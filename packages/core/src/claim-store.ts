import { randomUUID } from "node:crypto";
import { open, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { checkEvidence, type Claim, type ClaimStore } from "@pivot/extension-api";

const CLAIM_FILE = "claim.json";

// P6's `<workDir>/claim.json`: the only durable memory an external Executor gets, one per Ticket, never in the db.
// `put` runs `checkEvidence` so a claim with nothing a person could check never lands on disk, and replaces the file by
// rename from a synced temporary file, so a write that fails or is killed part-way leaves the previous claim whole (#45).
export function createFileClaimStore(workDir: string): ClaimStore {
  const path = join(workDir, CLAIM_FILE);
  return {
    async read(assignment) {
      let raw: string;
      try {
        raw = await readFile(path, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      const claim = JSON.parse(raw) as Claim;
      return claim.assignment === assignment ? claim : undefined;
    },
    async put(claim) {
      checkEvidence(claim.evidence);
      const temp = join(workDir, `.${CLAIM_FILE}.${randomUUID()}.tmp`);
      try {
        const handle = await open(temp, "wx");
        try {
          await handle.writeFile(JSON.stringify(claim), "utf8");
          await handle.sync();
        } finally {
          await handle.close();
        }
        await rename(temp, path);
      } finally {
        await rm(temp, { force: true });
      }
      // The rename is durable only once the directory entry is.
      const dir = await open(workDir, "r");
      try {
        await dir.sync();
      } finally {
        await dir.close();
      }
    },
  };
}
