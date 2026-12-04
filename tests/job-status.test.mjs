import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createStatusWriter } from "../src/job-status.mjs";

test("the status writer is opt-in", () => {
  assert.equal(createStatusWriter(undefined), undefined);
});

test("the latest snapshot excludes task content and only expires owned records", async () => {
  const tempRoot = await realpath(tmpdir());
  const folder = await mkdtemp(join(tempRoot, "codex-status-test-"));
  try {
    const jobId = randomUUID();
    const oldFile = join(folder, `codex-job-${randomUUID()}.json`);
    const unrelated = join(folder, "settings.json");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const file of [oldFile, unrelated]) {
      await writeFile(file, "{}");
      await utimes(file, twoDaysAgo, twoDaysAgo);
    }

    const write = createStatusWriter(folder);
    const startedAt = Date.now();
    const initial = {
      id: jobId, kind: "implementation", phase: "running_codex", startedAt,
      testStatus: "pending", result: { status: "running" },
    };
    const first = write(initial);
    await write({
      ...initial, phase: "finished", testStatus: "passed",
      result: { status: "completed", patch: "private patch", answer: "private answer" },
    });
    await first;

    const text = await readFile(join(folder, `codex-job-${jobId}.json`), "utf8");
    const status = JSON.parse(text);
    assert.doesNotMatch(text, /private/);
    assert.equal(status.jobId, jobId);
    assert.equal(status.status, "completed");
    assert.equal(status.phase, "finished");
    assert.equal(status.testStatus, "passed");
    assert.equal(status.patchReady, true);
    await assert.rejects(readFile(oldFile, "utf8"), { code: "ENOENT" });
    assert.equal(await readFile(unrelated, "utf8"), "{}");
  } finally {
    const resolved = await realpath(folder);
    if (resolved === folder && dirname(resolved) === tempRoot) {
      await rm(resolved, { recursive: true, force: true });
    }
  }
});
