---
name: codex-second-opinion
description: Delegate a code review or isolated implementation to the local Codex CLI when the user asks for Codex, an independent review, or help implementing a plan.
---

Antigravity owns the task and verifies the answer. Call the installed plugin's `codex_start` with the absolute path of the active project and a focused prompt. Include the relevant files, diff range, and observed behavior when available. Avoid sending credentials or unrelated context.

For a scoped review, read the relevant diff or file excerpts yourself and send them in the `context` field with paths. For tasks that need project-wide exploration, omit `context` so Codex can inspect the workspace in its read-only sandbox. If Codex cannot read the workspace, attach excerpts and retry.

If the user asks Codex to implement a change, first use Antigravity to write the plan, scope, acceptance criteria, and exact checks. Call `codex_execute` with the project path and that plan. Put the exact test commands in `testCommands` when known. Codex starts from the project's committed HEAD in a temporary checkout. Tell the user if their plan depends on uncommitted changes. Use the returned `baseCommit` to compare against the current repository, review the full patch, and check the command exit codes. Apply the patch through Antigravity only within the requested scope, and rerun the relevant checks if you apply it to the original project.

Keep the returned `jobId`. Call `codex_result` with that ID and `waitMs: 20000` until it returns a terminal status, or use `codex_cancel` if the work is superseded. Independently verify findings, patches, and test results. A completed job means Codex finished. Check the observed command results before reporting that a test passed.
