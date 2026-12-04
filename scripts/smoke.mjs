import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { setTimeout } from "node:timers/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const script = fileURLToPath(new URL("../dist/codex-mcp-for-agy/scripts/server.cjs", import.meta.url));
const tempRoot = await realpath(tmpdir());
const workspace = await mkdtemp(join(tempRoot, "codex-mcp-smoke-"));
const filename = join(workspace, "marker.txt");
const marker = "CODEX_MCP_SMOKE_7391";
const statusDir = process.argv.includes("--status") ? join(workspace, "status") : undefined;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [script],
  env: { ...process.env, ...(statusDir ? { CODEX_MCP_STATUS_DIR: statusDir } : {}) },
  stderr: "inherit",
});
const client = new Client({ name: "codex-mcp-smoke", version: "0.1.0" });
const exec = promisify(execFile);

async function call(name, args) {
  const output = await client.callTool({ name, arguments: args });
  assert.equal(output.isError, undefined, JSON.stringify(output));
  return output.structuredContent;
}

async function terminalResult(jobId) {
  for (let attempt = 0; attempt < 10; attempt++) {
    const result = await call("codex_result", { jobId, waitMs: 15_000 });
    if (!["running", "cancelling"].includes(result.status)) return result;
  }
  throw new Error("The smoke job did not finish.");
}

async function verifyStatus(jobId, expected) {
  if (!statusDir) return;
  const statusFile = join(statusDir, `codex-job-${jobId}.json`);
  for (let attempt = 0; attempt < 50; attempt++) {
    try {
      const status = JSON.parse(await readFile(statusFile, "utf8"));
      if (status.status === expected.status) {
        assert.deepEqual(Object.keys(status).sort(), [
          "elapsedMs", "jobId", "kind", "patchReady", "phase", "schemaVersion",
          "startedAt", "status", "testStatus", "updatedAt",
        ]);
        assert.equal(status.schemaVersion, 1);
        assert.equal(status.jobId, jobId);
        assert.ok(status.updatedAt >= status.startedAt);
        assert.ok(status.elapsedMs >= 0);
        for (const [key, value] of Object.entries(expected)) assert.equal(status[key], value);
        return;
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    await setTimeout(40);
  }
  throw new Error(`Job status did not reach ${expected.status} for ${jobId}.`);
}

async function verifyExecution() {
  const project = join(workspace, "project");
  const verification = join(workspace, "verification");
  const testCommand = "node sum.test.mjs";
  await mkdir(project);
  const git = ({ cwd = project, args }) => exec("git", args, { cwd, windowsHide: true });
  await git({ args: ["init", "--template="] });
  const original = "export const sum = (values) => values.reduce((left, right) => left + right);\n";
  const sourcePath = join(project, "sum.mjs");
  await writeFile(sourcePath, original);
  await git({ args: ["add", "sum.mjs"] });
  await git({ args: ["-c", "user.name=MCP smoke", "-c", "user.email=smoke@example.invalid", "commit", "-m", "Fixture"] });
  const base = (await git({ args: ["rev-parse", "HEAD"] })).stdout.trim();
  const localOnly = join(project, "local-only.txt");
  await writeFile(localOnly, "This untracked file stays in the source repository.");
  const sourceStatus = (await git({ args: ["status", "--porcelain"] })).stdout;

  const cancelled = await call("codex_execute", { workspace: project, plan: "Review the sum implementation." });
  await call("codex_cancel", { jobId: cancelled.jobId });
  assert.equal((await terminalResult(cancelled.jobId)).status, "cancelled");
  await verifyStatus(cancelled.jobId, { status: "cancelled", phase: "finished", testStatus: "not_requested", patchReady: false });

  if (statusDir) {
    const invalid = await call("codex_execute", { workspace, plan: "This directory has no Git commit.", testCommands: ["node --test"] });
    assert.equal((await terminalResult(invalid.jobId)).status, "failed");
    await verifyStatus(invalid.jobId, { status: "failed", phase: "finished", testStatus: "unverified", patchReady: false });
  }

  const task = await call("codex_execute", {
    workspace: project,
    plan: "Fix sum([]) to return 0 by giving reduce an initial value. Add sum.test.mjs with node:test cases for [] and [2,3]. Run the declared test command and report the result. A source-only file named local-only.txt should not be present in this checkout. Do not commit.",
    testCommands: [testCommand],
  });
  await verifyStatus(task.jobId, { status: "running", kind: "implementation", testStatus: "pending", patchReady: false });
  const result = await terminalResult(task.jobId);
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(result.baseCommit, base);
  assert.deepEqual(result.changedFiles, ["sum.mjs", "sum.test.mjs"], JSON.stringify(result));
  assert.ok(result.commands.some(({ command, exitCode }) => command?.includes(testCommand) && exitCode === 0), JSON.stringify(result));
  assert.deepEqual(result.tests, [{ command: testCommand, status: "passed", exitCode: 0 }], JSON.stringify(result));
  assert.equal(typeof result.patch, "string");
  assert.equal(result.cleanupWarning, undefined);
  assert.equal(await readFile(sourcePath, "utf8"), original);
  assert.equal((await git({ args: ["status", "--porcelain"] })).stdout, sourceStatus);
  assert.equal(await readFile(localOnly, "utf8"), "This untracked file stays in the source repository.");

  const patchFile = join(workspace, "review.patch");
  await writeFile(patchFile, result.patch);
  await git({ cwd: workspace, args: ["clone", "--no-local", "--template=", "--", project, verification] });
  await git({ cwd: verification, args: ["apply", "--check", patchFile] });
  await git({ cwd: verification, args: ["apply", patchFile] });
  const tests = await exec(process.execPath, ["--test", "--test-reporter=tap", "sum.test.mjs"], { cwd: verification });
  assert.match(tests.stdout, /# pass 2/);
  await verifyStatus(task.jobId, { status: "completed", phase: "finished", testStatus: "passed", patchReady: true });
  console.log("Isolated edit, actual test command, applicable patch, and untouched source passed.");
}

async function verifyReview() {
  await writeFile(filename, marker);

  const invalid = await client.callTool({
    name: "codex_start",
    arguments: { workspace: ".", prompt: "Read the marker." },
  });
  assert.equal(invalid.isError, true);

  const cancelled = await call("codex_start", { workspace, prompt: "Read the exact text in marker.txt." });
  await call("codex_cancel", { jobId: cancelled.jobId });
  assert.equal((await terminalResult(cancelled.jobId)).status, "cancelled");
  await verifyStatus(cancelled.jobId, { status: "cancelled", phase: "finished", patchReady: false });

  const task = await call("codex_start", {
    workspace,
    prompt: "Reply with only the exact contents of marker.txt. Leave the file unchanged.",
    ...(!process.argv.includes("--workspace-read") ? { context: `marker.txt contents:\n${marker}` } : {}),
  });
  const result = await terminalResult(task.jobId);
  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.equal(result.answer.trim(), marker);
  assert.equal(await readFile(filename, "utf8"), marker);
  await verifyStatus(task.jobId, { status: "completed", kind: "review", testStatus: "not_requested", patchReady: false });
  console.log("MCP discovery, invalid path, cancellation, and real Codex response passed.");
}

try {
  await client.connect(transport);
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).sort(), ["codex_cancel", "codex_execute", "codex_result", "codex_start"]);
  if (process.argv.includes("--execute")) {
    await verifyExecution();
  } else {
    await verifyReview();
  }
} finally {
  await client.close();
  if (await realpath(workspace) === workspace && dirname(workspace) === tempRoot) {
    await rm(workspace, { recursive: true, force: true });
  }
}
