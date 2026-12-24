#!/usr/bin/env node
// Checks the plugin for ChatGPT and Codex (packaging/openai/diatomic) and packs it for upload at
// platform.openai.com/plugins. The limits are OpenAI's submission rules.
//   node scripts/openai-plugin.mjs check         fail on what the portal would reject (CI)
//   node scripts/openai-plugin.mjs pack [file]   check, then write the ZIP (needs `zip`)
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = join(import.meta.dirname, "..");
const plugin = join(root, "packaging/openai/diatomic");
const readJson = (file) => JSON.parse(readFileSync(join(plugin, file), "utf8"));

function check() {
  const problems = [];
  const need = (ok, problem) => ok || problems.push(problem);
  const manifest = readJson("plugin.json");
  const { interface: listing, review } = manifest.extensions["com.openai"];
  const short = (value, max) => typeof value === "string" && value !== "" && value.length <= max;

  need(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(manifest.name), "name must be kebab-case");
  need(/^\d+\.\d+\.\d+$/.test(manifest.version), "version must be like 1.0.0");
  need(short(manifest.description, 1024), "description must be 1 to 1,024 characters");
  need(short(manifest.author?.name, 120), "author.name is required");
  need(short(listing.displayName, 30), "displayName must be 1 to 30 characters");
  need(short(listing.shortDescription, 30), "shortDescription must be 1 to 30 characters");
  need(short(listing.longDescription, 4000), "longDescription must be 1 to 4,000 characters");
  need(short(listing.developerName, 80), "developerName must be 1 to 80 characters");
  for (const key of ["websiteURL", "supportURL", "privacyPolicyURL", "termsOfServiceURL"])
    need(listing[key]?.startsWith("https://"), `${key} must be an https address`);
  need(listing.defaultPrompt?.length <= 3, "at most 3 default prompts");
  need(review.test_cases.positive.length === 5, "5 positive test cases are needed");
  need(review.test_cases.negative.length === 3, "3 negative test cases are needed");
  for (const key of ["logo", "composerIcon"]) {
    const file = join(plugin, listing[key] ?? "missing");
    const png = existsSync(file) && statSync(file).isFile() ? readFileSync(file) : undefined;
    const [width, height] = png ? [png.readUInt32BE(16), png.readUInt32BE(20)] : [0, 0];
    need(
      width === height && width >= 48 && width <= 4096,
      `${key} must be a square PNG, 48px or more`,
    );
  }

  for (const [name, server] of Object.entries(readJson("mcp.json").mcpServers)) {
    need(server.type === "streamable-http", `${name} must use streamable-http`);
    need(server.url?.startsWith("https://"), `${name} must have an https address`);
    need(server.extensions?.["com.openai"]?.auth?.type, `${name} must say how it signs in`);
  }

  const skills = readdirSync(join(plugin, "skills"));
  need(skills.length > 0, "at least one skill is needed");
  for (const skill of skills) {
    const text = readFileSync(join(plugin, "skills", skill, "SKILL.md"), "utf8");
    const [, head = "", body = ""] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text) ?? [];
    need(head.includes(`name: ${skill}\n`), `${skill}: the name must match its folder`);
    need(short(/^description: (.+)$/m.exec(head)?.[1], 1024), `${skill}: needs a description`);
    need(body.trim(), `${skill}: SKILL.md is empty`);
    need(`${manifest.name}:${skill}`.length <= 64, `${skill}: the name is too long`);
  }
  if (problems.length) throw new Error(problems.join("\n"));
  console.log(`The OpenAI plugin ${manifest.version} is ready to pack.`);
}

const [command, output = "diatomic-openai-plugin.zip"] = process.argv.slice(2);
try {
  if (command !== "check" && command !== "pack")
    throw new Error("Usage: node scripts/openai-plugin.mjs check | pack [file]");
  check();
  if (command === "pack") {
    const file = resolve(output);
    // zip adds to a file that exists, which would keep anything since removed.
    rmSync(file, { force: true });
    execFileSync("zip", ["-qrX", file, ".", "-x", "*.DS_Store"], { cwd: plugin });
    console.log(`Wrote ${file}`);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
