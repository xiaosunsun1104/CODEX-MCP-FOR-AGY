import { execFile } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { resolveOnPath, startCodex } from "./codex.mjs";

const exec = promisify(execFile);
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
gitEnv.GIT_CONFIG_NOSYSTEM = "1";
gitEnv.GIT_CONFIG_GLOBAL = process.platform === "win32" ? "NUL" : "/dev/null";
gitEnv.GIT_TERMINAL_PROMPT = "0";

async function git(command, cwd, args, signal, encoding = "utf8") {
  const { stdout } = await exec(command, ["-c", "gc.auto=0", ...args], {
    cwd,
    env: gitEnv,
    encoding,
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
    signal,
  });
  return stdout;
}

export function startExecution({ cwd, plan, testCommands }, onComplete, onPhase) {
  const gitCommand = resolveOnPath("git");
  if (!gitCommand) throw new Error("Git must be on PATH to run an implementation job.");

  const controller = new AbortController();
  const { signal } = controller;
  let stopReason;
  let finished = false;
  let tempPath;
  let tempRoot;

  async function execute() {
    let baseCommit;
    let result;
    try {
      const source = (await git(gitCommand, cwd, ["rev-parse", "--show-toplevel"], signal)).trimEnd();
      baseCommit = (await git(gitCommand, source, ["rev-parse", "--verify", "HEAD^{commit}"], signal)).trim();
      tempRoot = await realpath(tmpdir());
      tempPath = await mkdtemp(join(tempRoot, "codex-mcp-execute-"));
      const checkout = join(tempPath, "checkout");
      const gitDir = join(tempPath, "git");
      await mkdir(checkout);
      await git(gitCommand, checkout, ["init", "--template=", "--separate-git-dir", gitDir], signal);

      const repoArgs = ["--git-dir", gitDir, "--work-tree", checkout];
      const gitWork = (args, encoding) => git(gitCommand, checkout, [...repoArgs, ...args], signal, encoding);
      await gitWork(["-c", "protocol.file.allow=always", "fetch", "--depth=1", "--no-tags", "--no-recurse-submodules", "--", source, baseCommit]);
      await gitWork(["checkout", "--detach", baseCommit]);

      result = await new Promise((resolve, reject) => {
        signal.throwIfAborted();
        try {
          onPhase("running_codex");
          const stop = startCodex({ cwd: checkout, prompt: plan, sandboxMode: "workspace-write", testCommands }, (output) => {
            signal.removeEventListener("abort", cancel);
            resolve(output);
          });
          function cancel() {
            stop(stopReason);
          }
          signal.addEventListener("abort", cancel, { once: true });
        } catch (error) {
          reject(error);
        }
      });

      if (result.status === "completed") {
        onPhase("collecting_patch");
        await gitWork(["add", "-A", "--", "."]);
        const changed = await gitWork(["diff", "--cached", "--no-renames", "--name-only", "-z", baseCommit, "--"]);
        const changedFiles = changed.split("\0").slice(0, -1);
        result.changedFiles = changedFiles.slice(0, 200);
        result.changedFilesTruncated = changedFiles.length > result.changedFiles.length;
        const diffArgs = ["diff", "--cached", "--binary", "--full-index", "--no-ext-diff", "--no-textconv", baseCommit, "--"];
        try {
          const patch = await gitWork(diffArgs, "buffer");
          if (patch.length > 60_000) {
            result.patchOmitted = "The diff exceeds 60 KB. Split the plan into smaller tasks to retrieve an applyable patch.";
          } else {
            result.patch = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(patch);
          }
        } catch (error) {
          signal.throwIfAborted();
          if (error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || error.code === "ERR_ENCODING_INVALID_ENCODED_DATA") {
            result.patchOmitted = "The diff is too large or could not be decoded as UTF-8.";
          } else {
            throw error;
          }
        }
      }
    } catch (error) {
      result = { status: "failed", error: String(error.stderr || error.message).trim().slice(0, 4000) };
    } finally {
      if (tempPath) {
        try {
          const resolved = await realpath(tempPath);
          if (resolved !== tempPath || dirname(resolved) !== tempRoot) {
            throw new Error("The temporary workspace no longer resolves to the directory created for this job.");
          }
          await rm(resolved, { recursive: true, force: true, maxRetries: 3 });
        } catch (error) {
          result.cleanupWarning = error.message;
        }
      }
      finished = true;
      onComplete({
        ...(stopReason ? { status: stopReason } : { ...result, baseCommit }),
        ...(stopReason && result.cleanupWarning ? { cleanupWarning: result.cleanupWarning } : {}),
      });
    }
  }

  void execute();
  return (status) => {
    if (finished || stopReason) return false;
    stopReason = status;
    controller.abort();
    return true;
  };
}
