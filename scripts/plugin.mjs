#!/usr/bin/env node
// Keeps the Claude plugin (plugins/diatomic) on a published version of the CLI. Claude's directory
// follows main and requires an exact version, so run sync only after each npm release: a pin that
// isn't on npm yet would break the plugin for everyone who has it.
//   node scripts/plugin.mjs sync      pin packages/cli's version and rewrite the skills (needs pnpm build)
//   node scripts/plugin.mjs check     fail on what the directory would block (CI)
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";

const root = join(import.meta.dirname, "..");
const plugin = join(root, "plugins/diatomic");
const manifestFile = join(plugin, ".claude-plugin/plugin.json");
const mcpFile = join(plugin, ".mcp.json");
const CLI = "@diatomic-app/cli";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

/** Replace text that must be there, so a reworded skill fails here instead of shipping wrong. */
function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`setup.ts no longer has "${from}": update this script`);
  return text.replace(from, () => to);
}

const FIRST_STEPS = `If Diatomic's tools aren't available, say that this plugin needs Claude Code, or a Cowork session
running on the person's computer, with Node.js 22 or newer, and stop there.

If the project has no \`diatomic/\` folder, call \`project_import\` once before anything else. It
creates the folder from the project's own tokens and starts the live preview. Don't call it when
the folder exists: it would replace the saved theme. Give the person the preview's address from the
tool result, because it doesn't open by itself.

1. Call \`project_context\``;

async function sync() {
  const { version } = readJson(join(root, "packages/cli/package.json"));
  const res = await fetch(`https://registry.npmjs.org/${CLI}/${version}`);
  if (!res.ok) throw new Error(`${CLI}@${version} isn't on npm (${res.status}). Publish it first.`);

  const setup = join(root, "packages/cli/dist/commands/setup.js");
  if (!existsSync(setup)) throw new Error("Run pnpm build first.");
  const { SKILL, BRAND_GUIDELINES_SKILL } = await import(setup);
  // A plugin's skills are prefixed with its name: /diatomic:design, /diatomic:brand-guidelines.
  let design = swap(SKILL, "name: diatomic\n", "name: design\n");
  design = swap(design, "1. Call `project_context`", FIRST_STEPS);
  design = swap(design, "\nChange this file to fit how your team works.\n", "");
  const brand = swap(
    BRAND_GUIDELINES_SKILL,
    "name: diatomic-brand-guidelines\n",
    "name: brand-guidelines\n",
  );
  for (const [name, text] of [
    ["design", design],
    ["brand-guidelines", brand],
  ]) {
    const file = join(plugin, "skills", name, "SKILL.md");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }

  // Edit in place, to keep the files' formatting.
  const edit = (file, from, to) =>
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(from, () => to),
    );
  edit(manifestFile, /"version": "[^"]*"/, `"version": "${version}"`);
  edit(mcpFile, /"@diatomic-app\/cli[^"]*"/, `"${CLI}@${version}"`);
  console.log(`The plugin now runs ${CLI}@${version}.`);
}

function check() {
  const problems = [];
  const manifest = readJson(manifestFile);
  const server = readJson(mcpFile).mcpServers?.diatomic;
  const pin = `${CLI}@${manifest.version}`;
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version ?? "") || !server?.args?.includes(pin))
    problems.push(`.mcp.json must run ${pin}, the exact version in plugin.json`);
  for (const file of ["README.md", "LICENSE", manifest.icon])
    if (!existsSync(join(plugin, file ?? "missing icon"))) problems.push(`${file} is missing`);

  for (const entry of readdirSync(plugin, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(plugin, path);
    if (entry.isSymbolicLink()) problems.push(`${name} is a symbolic link`);
    else if (entry.isFile() && lstatSync(path).size > 256 * 1024)
      problems.push(`${name} is over 256 KiB`);
  }
  if (problems.length) throw new Error(problems.join("\n"));
  console.log(`The plugin is consistent and runs ${pin}.`);
}

const command = process.argv[2];
try {
  if (command === "sync") await sync();
  else if (command === "check") check();
  else throw new Error("Usage: node scripts/plugin.mjs sync | check");
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
