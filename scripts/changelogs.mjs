#!/usr/bin/env node
// Ensures every release updates both CHANGELOG.md and apps/docs/changelog.md.
//   node scripts/changelogs.mjs check
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(join(root, "packages", "cli", "package.json"), "utf8"));
const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const checks = [
  {
    file: "CHANGELOG.md",
    pattern: new RegExp(`^## \\[${escaped}\\] - \\d{4}-\\d{2}-\\d{2}$`, "m"),
    expected: `## [${version}] - YYYY-MM-DD`,
  },
  {
    file: "apps/docs/changelog.md",
    pattern: new RegExp(`^## ${escaped} · \\d{4}-\\d{2}-\\d{2}$`, "m"),
    expected: `## ${version} · YYYY-MM-DD`,
  },
];

const command = process.argv[2] ?? "check";
if (command !== "check") {
  console.error("Usage: node scripts/changelogs.mjs check");
  process.exit(2);
}

const missing = [];
for (const { file, pattern, expected } of checks) {
  const content = readFileSync(join(root, file), "utf8");
  if (!pattern.test(content)) {
    missing.push(`${file} (expected heading: ${expected})`);
  }
}

if (missing.length > 0) {
  console.error(`Missing changelog entry for v${version}:`);
  for (const m of missing) console.error(`  - ${m}`);
  process.exit(1);
}

console.log(`Changelogs updated for v${version}.`);
