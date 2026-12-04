import assert from "node:assert/strict";
import { test } from "node:test";
import { summarizeTests, trackTestCommands } from "../src/test-results.mjs";

const command = "node --test sum.test.mjs";
const tools = [command, "git diff --check"];

test("accepts exact completed commands and recognized shell wrappers", () => {
  const tracker = trackTestCommands(tools);
  tracker.record({ command: `"C:\\Program Files\\PowerShell\\pwsh.exe" -NoProfile -Command "${command}"`, status: "completed", exit_code: 0 });
  tracker.record({ command: "/bin/bash -lc 'git diff --check'", status: "completed", exit_code: 0 });
  assert.equal(summarizeTests(tools, tracker.results()), "passed");
});

test("ignores mentions, compound commands, and commands without an exit code", () => {
  const tracker = trackTestCommands(tools);
  for (const text of [`echo "${command}"`, `${command} || true`, `mystery -c "${command}"`]) {
    tracker.record({ command: text, status: "completed", exit_code: 0 });
  }
  tracker.record({ command, status: "completed", exit_code: null });
  assert.equal(summarizeTests(tools, tracker.results()), "unverified");
});

test("a failed check stays distinct from completed jobs and can pass on a rerun", () => {
  const tracker = trackTestCommands([command]);
  tracker.record({ command, status: "failed", exit_code: 1 });
  assert.equal(summarizeTests([command], tracker.results()), "failed");
  tracker.record({ command, status: "completed", exit_code: 0 });
  assert.equal(summarizeTests([command], tracker.results()), "passed");
  assert.equal(summarizeTests([], undefined), "not_requested");
});
