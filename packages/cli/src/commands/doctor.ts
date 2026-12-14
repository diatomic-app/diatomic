/**
 * `diatomic doctor`: check that this project can render in the live preview, and say how to fix
 * what can't. Reads only: it never installs, writes or runs the project's code, apart from
 * loading its vite.config to see which plugins it uses.
 */

import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, relative } from "node:path";
import {
  ADAPTERS,
  installed,
  previewFile,
  projectViteExtras,
  scanContext,
  scanProject,
  unsupported,
} from "@diatomic-app/design";
import { credentialSource, loadConfig } from "../config.js";
import { AGENTS, type AgentName } from "./setup.js";

export type Level = "ok" | "warn" | "fail";
export interface Check {
  level: Level;
  text: string;
  fix?: string;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const MARK: Record<Level, string> = { ok: "✓", warn: "!", fail: "✗" };

function portFree(port: number, host: string): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once("error", () => done(false));
    server.listen(port, host, () => server.close(() => done(true)));
  });
}

/** Where each agent's Diatomic setup lives in a project. */
function agentConfigured(project: string, agent: AgentName): boolean {
  const read = (f: string) => {
    try {
      return readFileSync(join(project, f), "utf8");
    } catch {
      return "";
    }
  };
  if (agent === "claude") return /"diatomic"\s*:/.test(read(".mcp.json"));
  if (agent === "opencode") return /"diatomic"\s*:/.test(read("opencode.json"));
  return /^\[mcp_servers\.diatomic\]/m.test(read(".codex/config.toml"));
}

export async function runChecks(
  project: string,
  options: { port: number; host: string; nodeVersion?: string },
): Promise<Check[]> {
  const checks: Check[] = [];
  const node = Number.parseInt((options.nodeVersion ?? process.versions.node).split(".")[0] ?? "0");
  checks.push(
    node >= 22
      ? { level: "ok", text: `Node.js ${options.nodeVersion ?? process.versions.node}` }
      : {
          level: "fail",
          text: `Node.js ${options.nodeVersion ?? process.versions.node} is too old`,
          fix: "Install Node.js 22 or newer.",
        },
  );

  if (!existsSync(join(project, "package.json"))) {
    checks.push({
      level: "warn",
      text: "No package.json here",
      fix: "Run diatomic in your app's folder (the one with package.json) to preview its components.",
    });
    return checks;
  }
  if (!existsSync(join(project, "node_modules")))
    checks.push({
      level: "fail",
      text: "The project's dependencies aren't installed",
      fix: "Run your package manager's install (npm install, pnpm install, yarn).",
    });

  const scan = await scanProject(project);
  const context = await scanContext(project);
  const frameworks = scan.frameworks.filter((f) => ADAPTERS[f].live);
  if (!frameworks.length)
    checks.push({
      level: "warn",
      text: "No React, Vue, Svelte, Solid or Preact found",
      fix: "The live preview renders those frameworks. Components designed in Diatomic still work.",
    });
  for (const f of frameworks) {
    const why = unsupported(project, f);
    checks.push(
      why
        ? { level: "fail", text: why }
        : { level: "ok", text: `${ADAPTERS[f].label} is installed` },
    );
  }
  checks.push(
    scan.components.length || context.pages.length
      ? {
          level: "ok",
          text: `Found ${plural(scan.components.length, "component")} and ${plural(context.pages.length, "page")}`,
        }
      : {
          level: "warn",
          text: "No components or pages found",
          fix: "Diatomic looks for component files (src/components, app/, routes/) and pages.",
        },
  );
  checks.push(
    scan.tokens.length
      ? { level: "ok", text: `Found ${plural(scan.tokens.length, "design token")}` }
      : {
          level: "warn",
          text: "No design tokens found",
          fix: "Diatomic reads CSS variables, Tailwind theme, SCSS variables and *.tokens.json.",
        },
  );

  const extras = await projectViteExtras(project);
  if (extras.plugins.length)
    checks.push({
      level: "ok",
      text: `Uses ${[...new Set(extras.plugins.map((p) => p.name.split(":")[0]))].join(", ")} from your vite.config`,
    });
  const tailwindVite = installed(project, "@tailwindcss/vite");
  if (tailwindVite && !extras.plugins.some((p) => p.name.startsWith("@tailwindcss/vite")))
    checks.push({
      level: "warn",
      text: "@tailwindcss/vite is installed but not in a vite.config Diatomic could read",
      fix: "Tailwind classes may not apply in the preview. Add a postcss.config with @tailwindcss/postcss, or a vite.config that uses the plugin.",
    });

  if (frameworks.includes("react")) {
    const wrapper = previewFile(project);
    checks.push(
      wrapper
        ? { level: "ok", text: `Frames are wrapped by ${wrapper}` }
        : {
            level: "warn",
            text: "No frame wrapper (diatomic/preview.tsx)",
            fix: "Components that need your app's providers (theme, router, data) won't render alone. Ask your agent to write diatomic/preview.tsx from your app's entry.",
          },
    );
  }

  checks.push(
    (await portFree(options.port, options.host))
      ? { level: "ok", text: `Port ${options.port} is free for the preview` }
      : {
          level: "warn",
          text: `Port ${options.port} is in use`,
          fix: `If it isn't a Diatomic preview already running, pass --preview-port <port>.`,
        },
  );

  const agents = AGENTS.filter((a) => agentConfigured(project, a));
  checks.push(
    agents.length
      ? { level: "ok", text: `Set up for ${agents.join(", ")}` }
      : {
          level: "warn",
          text: "Not set up for a coding agent yet",
          fix: "Run diatomic setup to use Diatomic from Claude Code, Codex or OpenCode.",
        },
  );
  const key = credentialSource(await loadConfig());
  checks.push(
    key === "none"
      ? {
          level: "ok",
          text: "No Anthropic key: fine when you use Diatomic from your own agent",
        }
      : { level: "ok", text: "Anthropic key found, for diatomic's own chat" },
  );
  return checks;
}

/** `diatomic doctor`. Exits 1 when something blocks the preview. */
export async function doctor(
  project: string,
  options: { port: number; host: string },
): Promise<number> {
  const checks = await runChecks(project, options);
  const out = (line: string) => process.stdout.write(`${line}\n`);
  out(`Checking ${relative(process.cwd(), project) || "."}\n`);
  for (const c of checks) {
    out(`${MARK[c.level]} ${c.text}`);
    if (c.fix) out(`  ${c.fix}`);
  }
  const failed = checks.filter((c) => c.level === "fail").length;
  out(failed ? `\n${failed} to fix before the preview can render.` : "\nReady.");
  return failed ? 1 : 0;
}
