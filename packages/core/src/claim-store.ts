import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { checkEvidence, type Claim, type ClaimStore } from "@pivot/extension-api";

const CLAIM_FILE = "claim.json";

// P6's `<workDir>/claim.json`: the only durable memory an external Executor gets, one per Ticket, never in the db.
// `put` runs `checkEvidence` so a claim with nothing a person could check never lands on disk.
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
      await writeFile(path, JSON.stringify(claim), "utf8");
    },
  };
}
