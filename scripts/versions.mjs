#!/usr/bin/env node
// Keeps every published package on one version, so a release can't ship a mix.
//   node scripts/versions.mjs check          fail if the packages disagree (CI and `pnpm release`)
//   node scripts/versions.mjs set 0.4.0      set every package to 0.4.0
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..", "packages");
// Skips folders with no package.json, such as the build leftovers of a removed package.
const packages = readdirSync(root)
  .map((dir) => join(root, dir, "package.json"))
  .filter((path) => existsSync(path))
  .map((path) => ({ path, json: JSON.parse(readFileSync(path, "utf8")) }));

const [command, version] = process.argv.slice(2);
if (command === "set") {
  if (!/^\d+\.\d+\.\d+(-[\w.]+)?$/.test(version ?? "")) {
    console.error("Usage: node scripts/versions.mjs set <x.y.z>");
    process.exit(2);
  }
  for (const p of packages) {
    p.json.version = version;
    writeFileSync(p.path, `${JSON.stringify(p.json, null, 2)}\n`);
  }
  console.log(`Set ${packages.length} packages to ${version}.`);
} else if (command === "check") {
  const versions = new Set(packages.map((p) => p.json.version));
  if (versions.size !== 1) {
    for (const p of packages) console.error(`${p.json.name}: ${p.json.version}`);
    console.error("Packages must share one version: node scripts/versions.mjs set <x.y.z>");
    process.exit(1);
  }
  const tag = process.env.GITHUB_REF_NAME;
  if (tag?.startsWith("v") && tag.slice(1) !== [...versions][0]) {
    console.error(`Tag ${tag} doesn't match the package version ${[...versions][0]}.`);
    process.exit(1);
  }
  console.log(`All ${packages.length} packages are at ${[...versions][0]}.`);
} else {
  console.error("Usage: node scripts/versions.mjs check | set <x.y.z>");
  process.exit(2);
}
