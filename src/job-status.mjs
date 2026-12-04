import { mkdir, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout } from "node:timers/promises";

const retentionMs = 24 * 60 * 60 * 1000;
const cleanupIntervalMs = 60 * 60 * 1000;
const statusName = /^codex-job-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:json|tmp)$/u;
const retryableRenameErrors = new Set(["EACCES", "EBUSY", "EEXIST", "EPERM"]);

async function replaceSnapshot(temporary, file) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, file);
      return;
    } catch (error) {
      if (attempt === 5 || !retryableRenameErrors.has(error.code)) throw error;
      await setTimeout(25 * (attempt + 1));
    }
  }
}

export function createStatusWriter(directory) {
  if (!directory) return undefined;
  if (!isAbsolute(directory)) {
    console.error("Job status export requires an absolute CODEX_MCP_STATUS_DIR.");
    return undefined;
  }

  let pending = Promise.resolve();
  let lastCleanup = 0;
  let reportedFailure = false;

  return (job) => {
    const now = Date.now();
    const snapshot = {
      schemaVersion: 1,
      jobId: job.id,
      kind: job.kind,
      status: job.result.status,
      phase: job.phase,
      startedAt: new Date(job.startedAt).toISOString(),
      updatedAt: new Date(now).toISOString(),
      elapsedMs: Math.max(0, now - job.startedAt),
      testStatus: job.testStatus,
      patchReady: job.result.status === "completed" && Boolean(job.result.patch),
    };
    pending = pending.then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const file = join(directory, `codex-job-${job.id}.json`);
      const temporary = join(directory, `codex-job-${job.id}.tmp`);
      try {
        await writeFile(temporary, JSON.stringify(snapshot) + "\n", { mode: 0o600, flag: "wx" });
        await replaceSnapshot(temporary, file);
      } catch (error) {
        await unlink(temporary).catch(() => {});
        throw error;
      }

      if (now - lastCleanup >= cleanupIntervalMs) {
        lastCleanup = now;
        const entries = await readdir(directory, { withFileTypes: true });
        const oldCandidates = entries.filter((entry) => entry.isFile() && statusName.test(entry.name));
        for (const entry of oldCandidates) {
          const path = join(directory, entry.name);
          const fileInfo = await stat(path).catch(() => undefined);
          if (fileInfo && now - fileInfo.mtimeMs > retentionMs) await unlink(path).catch(() => {});
        }
      }
    }).catch((error) => {
      if (!reportedFailure) {
        console.error(`Could not write local Codex job status (${error.code ?? "unknown"}). Check CODEX_MCP_STATUS_DIR.`);
        reportedFailure = true;
      }
    });
    return pending;
  };
}
