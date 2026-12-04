const knownShells = new Set([
  "bash", "bash.exe", "sh", "sh.exe", "zsh", "fish",
  "pwsh", "pwsh.exe", "powershell", "powershell.exe", "cmd", "cmd.exe",
]);

function shellScript(command) {
  const match = command.match(/^(?:"([^"]+)"|'([^']+)'|(\S+))\s+([\s\S]+)$/u);
  if (!match) return undefined;
  const shell = (match[1] ?? match[2] ?? match[3]).split(/[\\/]/u).at(-1).toLowerCase();
  if (!knownShells.has(shell)) return undefined;

  const script = match[4].match(/^(?:(?:-[a-z][a-z0-9-]*|\/[ds])\s+)*?(?:-command|-lc|-c|\/c)\s+([\s\S]+)$/iu)?.[1].trim();
  if (!script) return undefined;
  if ((script.startsWith('"') && script.endsWith('"')) || (script.startsWith("'") && script.endsWith("'"))) {
    return script.slice(1, -1);
  }
  return script;
}

export function trackTestCommands(commands) {
  const tests = new Map(commands.map((command) => [command, { command, status: "unverified" }]));
  return {
    record({ command, status, exit_code: exitCode }) {
      if (typeof command !== "string" || !Number.isInteger(exitCode)) return;
      const observed = command.trim();
      const match = tests.has(observed) ? observed : shellScript(observed);
      if (!tests.has(match)) return;
      if (status !== "completed" && status !== "failed") return;
      tests.set(match, { command: match, status: exitCode === 0 && status === "completed" ? "passed" : "failed", exitCode });
    },
    results() {
      return [...tests.values()];
    },
  };
}

export function summarizeTests(commands, results) {
  if (!commands.length) return "not_requested";
  if (results?.some((test) => test.status === "failed")) return "failed";
  if (results?.length === new Set(commands).size && results.every((test) => test.status === "passed")) return "passed";
  return "unverified";
}
