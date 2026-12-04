# CODEX-MCP-FOR-AGY

[简体中文](README.md)

Antigravity delegates read-only reviews or implementation plans to your local Codex CLI. Antigravity owns the plan, verifies the result, and decides whether to apply the patch.

This is the reverse companion to [AGY-MCP-FOR-CODEX](https://github.com/xiaosunsun1104/AGY-MCP-FOR-CODEX). Both can be installed together.

## Install

You need Node.js 22 or newer, the Antigravity CLI, and a Codex CLI that supports `codex exec --ignore-user-config`. Run `codex login` and make sure `node` and `codex` are on the path Antigravity inherits. On Windows, the bridge supports `codex.exe` and the official npm installation of Codex.

Download a plugin ZIP or Windows setup from [GitHub Releases](https://github.com/xiaosunsun1104/CODEX-MCP-FOR-AGY/releases).

- **Windows setup**. Close Antigravity, run `*-windows-setup.exe`, and reopen Antigravity after installation. The setup is unsigned. The ZIP contains the same plugin.
- **Plugin ZIP**. Extract it and run the following commands from the folder that contains `plugin.json`. The ZIP already includes the MCP server and its npm dependencies.

```sh
agy plugin validate --strict .
agy plugin install .
```

If you are installing from source, run the following commands from the project directory.

```sh
npm ci
npm run build
agy plugin validate --strict ./dist/codex-mcp-for-agy
agy plugin install ./dist/codex-mcp-for-agy
```

The build directory contains the complete plugin. Open your project in a new Antigravity chat and approve the plugin's MCP call if Antigravity prompts you. The Codex desktop app can stay closed.

> Ask Codex to review my uncommitted changes independently in read-only mode. Verify its findings yourself and report them in order of impact.

For a custom Codex installation, set `CODEX_MCP_CODEX_PATH` to the absolute path of the Codex executable before starting Antigravity. On Windows this must point to an `.exe`.

If Codex responds on Windows but direct file reads fail, try a standalone Codex CLI and select `mxc`, `elevated`, or `unelevated` via `CODEX_MCP_WINDOWS_SANDBOX` as permitted by your device policy. [Codex Windows sandbox docs](https://learn.chatgpt.com/docs/windows/windows-sandbox)

## Tools

| Tool | Purpose |
| --- | --- |
| `codex_start` | Submit a task and workspace path, optionally attach a diff or source excerpts, then receive a job ID |
| `codex_execute` | Run a plan in a temporary Git checkout; use `testCommands` to track exact test exit codes |
| `codex_result` | Check status and retrieve the result, with an optional wait of up to 20 seconds |
| `codex_cancel` | Stop an active job started by the plugin |

Each task can run for up to five minutes. The plugin keeps jobs and results in memory for the lifetime of its MCP server. The bridge uses the current Codex login and starts tasks independently of personal Codex configuration. Codex handles the prompt and any project content it reads according to its service settings.

Antigravity can attach a diff or excerpts in `context` to request a review even when the local Codex sandbox cannot read the workspace.

## Delegate implementation to Codex

Open a Git project with an existing commit in Antigravity and make sure Git is on the path. Try this prompt.

> Plan the fix, identify the files in scope, and name the tests to run. Send the plan to Codex with `codex_execute` and wait for `codex_result`. Verify the patch and the test exit codes, then give me your review.

Implementation starts in a temporary checkout of committed `HEAD`. Local changes, installed dependencies, and submodule working directories stay in the source workspace. Codex can edit files and run local tests in the checkout. The result includes the base commit, patch, changed files, and observed command output. Antigravity decides whether to apply the patch to the source. Patches over 60 KB are marked as omitted, so their plans can be split into smaller tasks. The bridge attempts to clean up the checkout at the end of the job.

## Local job status

Set `CODEX_MCP_STATUS_DIR` in the MCP server's environment to an absolute path to a private directory. You can also add it to `mcpServers.codex.env` in the installed plugin's `mcp_config.json`, preserving any existing variables, and reload the plugin. Status export is off by default.

Each job writes a `codex-job-<jobId>.json` snapshot for a local dashboard.

| Field | Meaning |
| --- | --- |
| `schemaVersion`, `jobId`, `kind` | Format version 1, job ID, and `review` or `implementation` |
| `status` | `running`, `cancelling`, `completed`, `failed`, `cancelled`, or `timed_out` |
| `phase` | `preparing_checkout`, `running_codex`, `collecting_patch`, or `finished` |
| `startedAt`, `updatedAt`, `elapsedMs` | UTC timestamps and elapsed milliseconds |
| `testStatus`, `patchReady` | Test outcome and whether the result has a nonempty patch available for review |

`testStatus` can be `not_requested`, `pending`, `passed`, `failed`, or `unverified`. List exact `testCommands` in `codex_execute` to track observed exit codes. A command that cannot be matched stays unverified. Job completion and test success are separate fields.

The snapshots contain only these fields. Project paths, prompts, command output, and patches stay in the existing MCP workflow. Active jobs refresh roughly every 15 seconds. Readers can mark an active record as unknown after 45 seconds without an update. The bridge periodically removes records older than 24 hours when writing status. This interface is available for a local dashboard; Agent HUD needs a separate adapter.

Run `npm test` to check status and exit-code tracking. Run `npm run smoke` to verify supplied context or use `npm run smoke -- --workspace-read` to verify direct file reads. Run `npm run smoke -- --execute --status` to verify edits, test exit codes, patch application, source isolation, and status snapshots. Integration tests use your current Codex account. To remove the plugin, run `agy plugin uninstall codex-mcp-for-agy`.

The current version is a Windows preview. macOS and Linux installation still need testing. Source is covered by the [MIT license](LICENSE), and the plugin bundle includes third-party notices.
