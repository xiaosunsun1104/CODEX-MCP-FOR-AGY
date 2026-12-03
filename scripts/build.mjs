import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const folder = new URL("../dist/codex-mcp-for-agy/", import.meta.url);
await mkdir(folder, { recursive: true });
await cp(new URL("../plugin/", import.meta.url), folder, { recursive: true });
for (const file of ["README.md", "README.en.md", "LICENSE"]) {
  await cp(new URL(`../${file}`, import.meta.url), new URL(file, folder));
}
const { metafile } = await build({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: [fileURLToPath(new URL("../src/server.mjs", import.meta.url))],
  outfile: fileURLToPath(new URL("scripts/server.cjs", folder)),
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  metafile: true,
});

const packageDirs = new Set();
for (const file of Object.keys(metafile.inputs)) {
  const matches = [...file.matchAll(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+/g)];
  const last = matches.at(-1);
  if (last) packageDirs.add(file.slice(0, last.index + last[0].length));
}

const notices = ["Licenses for third-party code bundled with CODEX-MCP-FOR-AGY."];
for (const dir of [...packageDirs].sort()) {
  const packageUrl = new URL(`../${dir}/`, import.meta.url);
  const { name, version } = JSON.parse(await readFile(new URL("package.json", packageUrl), "utf8"));
  const license = await readFile(new URL("LICENSE", packageUrl), "utf8");
  notices.push(`${name} @ ${version}\n\n${license.trimEnd()}`);
}
await writeFile(new URL("THIRD_PARTY_NOTICES.txt", folder), notices.join("\n\n-----\n\n") + "\n");
