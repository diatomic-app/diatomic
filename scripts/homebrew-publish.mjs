#!/usr/bin/env node
// Generates packaging/homebrew/diatomic.rb for a published CLI version and pushes it to
// github.com/diatomic-app/homebrew-tap (Formula/diatomic.rb).
//   node scripts/homebrew-publish.mjs [version] [--wait] [--dry-run]
// In CI, set HOMEBREW_TAP_TOKEN (fine-grained PAT with Contents: Read and write on the tap repo).
// Locally, it uses the authenticated `gh` CLI (and creates the tap repo if it does not exist).
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const TAP_REPO = "diatomic-app/homebrew-tap";
const TAP_URL = `https://github.com/${TAP_REPO}.git`;
const root = join(import.meta.dirname, "..");

const args = process.argv.slice(2);
const wait = args.includes("--wait");
const dryRun = args.includes("--dry-run");
const positional = args.filter((arg) => !arg.startsWith("--"));
const version =
  positional[0] ??
  JSON.parse(readFileSync(join(root, "packages/cli/package.json"), "utf8")).version;

function runGitWithAuth(gitArgs, authHeader, errorMessage) {
  try {
    execFileSync("git", ["-c", `http.https://github.com/.extraheader=${authHeader}`, ...gitArgs], {
      stdio: "inherit",
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch {
    throw new Error(errorMessage);
  }
}

function hasGitIdentity(dir) {
  try {
    execFileSync("git", ["-C", dir, "config", "user.name"], { stdio: "ignore" });
    execFileSync("git", ["-C", dir, "config", "user.email"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function generateFormula() {
  const formulaScript = join(root, "scripts/homebrew-formula.mjs");
  const maxAttempts = wait ? 6 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      execFileSync(process.execPath, [formulaScript, version], { stdio: "inherit" });
      return;
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      console.log(
        `Waiting 5s for @diatomic-app/cli@${version} on npm (${attempt}/${maxAttempts})...`,
      );
      await sleep(5000);
    }
  }
}

async function main() {
  await generateFormula();

  if (dryRun) {
    console.log(`Dry run complete: packaging/homebrew/diatomic.rb generated for ${version}.`);
    return;
  }

  const token = process.env.HOMEBREW_TAP_TOKEN;
  const authHeader = token
    ? `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`
    : null;

  const tempDir = mkdtempSync(join(tmpdir(), "diatomic-homebrew-"));
  const tapDir = join(tempDir, "tap");
  try {
    if (authHeader) {
      runGitWithAuth(
        ["clone", "--depth=1", TAP_URL, tapDir],
        authHeader,
        `Failed to clone ${TAP_REPO} using HOMEBREW_TAP_TOKEN.`,
      );
    } else {
      let exists = true;
      try {
        execFileSync("gh", ["repo", "view", TAP_REPO], { stdio: "ignore" });
      } catch {
        exists = false;
      }
      if (!exists) {
        execFileSync(
          "gh",
          [
            "repo",
            "create",
            TAP_REPO,
            "--public",
            "--add-readme",
            "--description",
            "Homebrew tap for Diatomic",
          ],
          { stdio: "inherit" },
        );
      }
      execFileSync("gh", ["repo", "clone", TAP_REPO, tapDir, "--", "--depth=1"], {
        stdio: "inherit",
      });
    }

    mkdirSync(join(tapDir, "Formula"), { recursive: true });
    copyFileSync(join(root, "packaging/homebrew/diatomic.rb"), join(tapDir, "Formula/diatomic.rb"));
    execFileSync("git", ["-C", tapDir, "add", "Formula/diatomic.rb"], { stdio: "inherit" });

    try {
      execFileSync("git", ["-C", tapDir, "diff", "--cached", "--quiet"]);
      console.log(`Formula is already up to date for v${version}.`);
      return;
    } catch {
      // Staged changes present; proceed to commit and push.
    }

    const commitArgs = hasGitIdentity(tapDir)
      ? ["-C", tapDir, "commit", "-m", `diatomic ${version}`]
      : [
          "-C",
          tapDir,
          "-c",
          "user.name=github-actions[bot]",
          "-c",
          "user.email=41898282+github-actions[bot]@users.noreply.github.com",
          "commit",
          "-m",
          `diatomic ${version}`,
        ];
    execFileSync("git", commitArgs, { stdio: "inherit" });

    if (authHeader) {
      runGitWithAuth(
        ["-C", tapDir, "push", "origin", "HEAD"],
        authHeader,
        `Failed to push Formula/diatomic.rb to ${TAP_REPO} using HOMEBREW_TAP_TOKEN.`,
      );
    } else {
      execFileSync("git", ["-C", tapDir, "push", "origin", "HEAD"], { stdio: "inherit" });
    }

    console.log(`Published diatomic ${version} to ${TAP_REPO}.`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
