import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { startCodex } from "./codex.mjs";
import { startExecution } from "./execution.mjs";
import { createStatusWriter } from "./job-status.mjs";
import { summarizeTests } from "./test-results.mjs";
import manifest from "../plugin/plugin.json" with { type: "json" };

const server = new McpServer(
  { name: "codex-mcp-for-agy", version: manifest.version },
  { instructions: "Antigravity leads. Delegate reviews with codex_start and approved implementation plans with codex_execute. Independently verify findings, patches and test results." },
);
const jobs = new Map();
const maxRunning = 2;
const maxRetained = 32;
const jobId = z.uuid().describe("The ID returned by codex_start or codex_execute.");
const workspace = z.string().trim().min(1).describe("Absolute path to the current project directory.");
const writeStatus = createStatusWriter(process.env.CODEX_MCP_STATUS_DIR);

function reply(data, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
    ...(isError ? { isError: true } : {}),
  };
}

async function workspacePath(workspace) {
  if (!isAbsolute(workspace)) throw new Error("workspace must be an absolute path.");
  const cwd = await realpath(workspace);
  if (!(await stat(cwd)).isDirectory()) throw new Error("workspace must be a directory.");
  return cwd;
}

function publicJob(job) {
  return { jobId: job.id, ...job.result };
}

function stopJobs() {
  for (const job of jobs.values()) job.stop("cancelled");
}

async function startJob(workspace, { kind, phase, testCommands = [] }, start) {
  try {
    const cwd = await workspacePath(workspace);
    const running = Array.from(jobs.values()).filter((job) =>
      job.result.status === "running" || job.result.status === "cancelling",
    );
    if (running.length >= maxRunning) {
      return reply({ error: "Two Codex tasks are already active. Wait for a result or cancel one." }, true);
    }
    while (jobs.size >= maxRetained) {
      const done = Array.from(jobs.values()).find((job) => !running.includes(job));
      jobs.delete(done.id);
    }

    const id = randomUUID();
    const job = {
      id, kind, phase, result: { status: "running" }, waiters: new Set(),
      startedAt: Date.now(), testStatus: testCommands.length ? "pending" : "not_requested",
    };
    job.stop = start(cwd, (result) => {
      clearTimeout(job.deadline);
      clearInterval(job.heartbeat);
      job.result = result;
      job.phase = "finished";
      job.testStatus = summarizeTests(testCommands, result.tests);
      void writeStatus?.(job);
      for (const waiter of job.waiters) waiter();
    }, (phase) => {
      job.phase = phase;
      void writeStatus?.(job);
    });
    job.deadline = setTimeout(() => job.stop("timed_out"), 300_000);
    jobs.set(id, job);
    if (writeStatus) {
      void writeStatus(job);
      job.heartbeat = setInterval(() => void writeStatus(job), 15_000);
      job.heartbeat.unref();
    }
    return reply(publicJob(job));
  } catch (error) {
    return reply({ error: error.message }, true);
  }
}

server.registerTool("codex_start", {
  description: "Ask the local Codex CLI to tackle a focused read-only coding task. Include context to review a supplied diff or code without shell access. Use codex_result with the returned jobId.",
  inputSchema: {
    workspace,
    prompt: z.string().trim().min(1).max(20_000).describe("Focused instructions for Codex, including relevant files, diff range or symptoms."),
    context: z.string().trim().min(1).max(100_000).optional().describe("Relevant source text or diff to review. When provided, Codex relies on this text and shell access is disabled. Exclude secrets and unrelated content."),
  },
  annotations: { readOnlyHint: true, openWorldHint: true },
}, ({ workspace, prompt, context }) =>
  startJob(workspace, { kind: "review", phase: "running_codex" },
    (cwd, complete) => startCodex({ cwd, prompt, context }, complete)),
);

server.registerTool("codex_execute", {
  description: "Implement an Antigravity-authored plan in a temporary Git checkout of committed HEAD. Returns a jobId. Use codex_result to retrieve a patch and observed command results. The original repository is never edited by this tool.",
  inputSchema: {
    workspace,
    plan: z.string().trim().min(1).max(20_000).describe("The implementation plan, files in scope, acceptance criteria, and exact project checks to run."),
    testCommands: z.array(z.string().trim().min(1).max(500).regex(/^[^\r\n]+$/u)).max(8).optional()
      .describe("Exact single-line test commands for Codex to run individually. Observed exit codes determine their status."),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
}, ({ workspace, plan, testCommands }) =>
  startJob(workspace, { kind: "implementation", phase: "preparing_checkout", testCommands },
    (cwd, complete, progress) => startExecution({ cwd, plan, testCommands }, complete, progress)),
);

server.registerTool("codex_result", {
  description: "Retrieve the status and completed answer for a Codex task. Optionally wait up to 20 seconds before returning.",
  inputSchema: {
    jobId,
    waitMs: z.number().int().min(0).max(20_000).optional(),
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
}, async ({ jobId: id, waitMs = 0 }, { signal }) => {
  const job = jobs.get(id);
  if (!job) return reply({ error: "Unknown or expired Codex job ID." }, true);

  if (waitMs && ["running", "cancelling"].includes(job.result.status) && !signal.aborted) {
    await new Promise((resolve) => {
      function finish() {
        clearTimeout(timer);
        job.waiters.delete(finish);
        signal.removeEventListener("abort", finish);
        resolve();
      }
      const timer = setTimeout(finish, waitMs);
      job.waiters.add(finish);
      signal.addEventListener("abort", finish, { once: true });
    });
  }
  return reply(publicJob(job));
});

server.registerTool("codex_cancel", {
  description: "Cancel an active Codex task started by this plugin. Use codex_result to confirm cancellation.",
  inputSchema: { jobId },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
}, ({ jobId: id }) => {
  const job = jobs.get(id);
  if (!job) return reply({ error: "Unknown or expired Codex job ID." }, true);
  if (job.result.status === "running" && job.stop("cancelled")) {
    job.result = { status: "cancelling" };
    void writeStatus?.(job);
  }
  return reply(publicJob(job));
});

server.server.onclose = stopJobs;
function closeServer() {
  stopJobs();
  void server.close();
}
process.stdin.once("end", closeServer);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, closeServer);
}
server.connect(new StdioServerTransport()).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
