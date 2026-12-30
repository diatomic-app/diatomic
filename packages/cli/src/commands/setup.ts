/**
 * `diatomic setup`: connect Diatomic to the coding agent you already use, in this project.
 * Writes each agent's project config (merging, never replacing what's there) so the agent starts
 * Diatomic's MCP server, plus skills that say how to use it. The files are plain and meant to be
 * read and changed.
 */

import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { setupWorkspace } from "@diatomic-app/design";
import { summarizeImport } from "./preview.js";

export const AGENTS = ["claude", "codex", "opencode", "gemini", "antigravity", "pi"] as const;
export type AgentName = (typeof AGENTS)[number];

/** How an agent starts the server: npx, so nothing has to be installed globally. */
export const SERVER_COMMAND = ["npx", "-y", "@diatomic-app/cli", "mcp"] as const;

/**
 * The command for this copy of Diatomic: the installer's own `diatomic` command when it was
 * installed with install.sh or Homebrew (which may bring a Node.js that isn't on the PATH, so
 * npx wouldn't be found), npx when it came from npm, else this build (run from a clone), so a
 * development build is what the agent starts.
 */
export function serverCommand(
  script = process.argv[1] ?? "",
  launcher = process.env.DIATOMIC_LAUNCHER,
  options: { build?: boolean } = {},
): string[] {
  const extra = options.build ? ["--build"] : [];
  if (launcher) return [launcher, "mcp", ...extra];
  if (!script || /[\\/]node_modules[\\/]|[\\/]_npx[\\/]/.test(script))
    return [...SERVER_COMMAND, ...extra];
  return ["node", script, "mcp", ...extra];
}

/** Each agent's name as people know it. */
export const LABEL: Record<AgentName, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  gemini: "Gemini CLI",
  antigravity: "Antigravity",
  pi: "Pi",
};

/** "Claude Code, Codex or Pi", for messages. */
export const agentNames = (word: "and" | "or"): string =>
  new Intl.ListFormat("en-GB", { type: word === "and" ? "conjunction" : "disjunction" }).format(
    Object.values(LABEL),
  );

/** The project file each agent reads its MCP servers from. */
export const CONFIG_FILE: Record<AgentName, string> = {
  claude: ".mcp.json",
  codex: ".codex/config.toml",
  opencode: "opencode.json",
  gemini: ".gemini/settings.json",
  antigravity: ".agents/mcp_config.json",
  pi: ".pi/mcp.json",
};

/**
 * Where each agent finds project skills. Claude Code has its own folder; the others share the
 * Agent Skills folder, so one copy serves them all.
 */
const skillsFolder = (agent: AgentName) =>
  agent === "claude" ? ".claude/skills" : ".agents/skills";

export interface SetupChange {
  agent: AgentName;
  file: string;
  status: "added" | "already";
}

export const SKILL = `---
name: diatomic
description: Prototype, check and tweak UI components and pages with Diatomic's live preview. Use when designing or changing components, pages, theming, brand guidelines, spacing, radius, shadows or motion in this project.
---

# Designing with Diatomic

Diatomic renders this project's real components and pages from source in a live preview, so you
and the person can see every change as you make it.

1. Call \`project_context\` and \`brand_get\` first. Read the pages closest to what you're building,
   the docs that set rules, and any saved brand guidelines (\`diatomic/brand.md\`), and reuse the
   project's components and tokens.
2. Edit the component's source file. Its frame in the preview opens and updates by itself.
   To move a new component or change into focus on the canvas, call \`component_focus\` with
   its file or name. To show it in the chat, call \`component_show\` with its name or file, and
   again after a change. For one that needs composing (a dialog, select or tabs), pass \`usage\`.
3. If a frame says a component needs a provider (theme, router, data client), write
   \`diatomic/preview.tsx\`: a default-export component that wraps \`children\` in the providers the
   app's entry sets up, with an in-memory router and sample data instead of network calls.
   Leave out providers that add layout (a sidebar shell): they change how every frame looks.
   With TanStack Router, render \`RouterProvider\` with \`createMemoryHistory()\` and a root route
   whose component returns the frame's children.
4. For pages and components that show app data, call \`component_data\` with the file. It finds
   the props, route params and data the code reads and how the app renders it, and drafts an
   example. Fill the draft with real values from the app's data files, then save it with
   \`component_examples_save\`. Don't guess props.
5. Take spacing and type sizes from \`design_scale\` instead of inventing pixel values.
6. Check \`comments_list\` for feedback left on the canvas, and answer with \`comment_reply\`.
7. Fix the accessibility problems and brand-guideline warnings the preview and \`component_check\` report.
8. If components fail to render because workspace packages or generated assets haven't been built yet, call \`project_build\`.

Change this file to fit how your team works.
`;

export const BRAND_GUIDELINES_SKILL = `---
name: diatomic-brand-guidelines
description: Interpret existing brand guidelines (PDF, web page, Markdown, Figma/Notion export) or infer clear, scannable brand guidelines from a project's designs, and enforce them consistently across UI work.
---

# Brand Guidelines Harness

Use this skill whenever the user asks to interpret brand guidelines, generate brand guidelines
from an existing codebase, audit brand consistency, or design new components in a project's brand.

## Non-negotiable consistency rules

1. **Always distinguish sources.** Every rule MUST carry an explicit \`source\`:
   - \`"document"\` — directly stated in a provided brand guideline document (include \`citation\`).
   - \`"inferred"\` — derived from the project's actual tokens, CSS variables, or components (cite the file/token).
   - \`"recommended"\` — filled in from WCAG 2.2 AA or established UI best practice where the source is thin or silent. Never present a recommendation as a fact from the source document.
2. **State the intent ("Why").** Never emit a bare rule ("Use 8px radius"). Every rule must explain the reason behind it in one plain sentence so people and agents know how to apply it to edge cases.
3. **Include concrete Do and Don't examples.** Every rule must have both a \`do\` and a \`dont\` with a short label, plain description, and structured \`preview\` metadata (\`button\`, \`swatch\`, \`type\`, \`radius\`, \`spacing\`, \`motion\`, or \`copy\`) so the Diatomic Brand page renders live examples from the project's real tokens.
4. **Keep it one-page and skimmable.** Prefer 6–10 high-signal rules covering colour, typography, radius, spacing, motion, accessibility, and voice (plus logo/imagery when present) over long prose.
5. **Keep machine and human forms in sync.** Always save through \`brand_write\`, which writes both \`diatomic/brand.json\` and \`diatomic/brand.md\` atomically and updates the live Brand page.

## Workflow

### A. Interpreting an existing guideline document
1. Call \`brand_study\` with \`file\` (PDF, Markdown, HTML, text), \`url\`, or \`text\`.
2. Review the extracted colours, fonts, tokens, rules, citations, and \`gaps\`.
3. Refine rule titles, plain-language statements, \`intent\`, and \`do\`/\`dont\` examples so a reader can skim them faster than the source document.
4. Fill any \`gaps\` with clearly labeled \`source: "recommended"\` rules (e.g. WCAG 2.2 AA contrast 4.5:1 / 3:1, 24×24px targets, \`prefers-reduced-motion\`).
5. Save with \`brand_write\` (passing \`theme\` when the document defines a clear primary seed colour, font, radius, or spacing unit).

### B. Inferring guidelines from a project with no written guidelines
1. Call \`brand_infer\` (and \`project_scan\` / \`project_context\` if you need extra context on component variants or pages).
2. Review every inferred rule against the project's actual tokens and components, tightening descriptions and examples.
3. Keep gap-filling practices labeled \`source: "recommended"\`.
4. Save with \`brand_write\`.

### C. Enforcing guidelines when designing UI
1. Call \`brand_get\` before creating or modifying components or pages.
2. Apply the saved brand tokens (colour, font, radius, spacing, motion) and voice rules.
3. Run \`component_check\` on specs and inspect the live preview for accessibility errors or brand-guideline warnings; resolve them before finishing.
`;

/** The command each agent runs as, where it isn't the agent's name. */
const COMMAND: Partial<Record<AgentName, string>> = { antigravity: "agy" };

/** Which agents' commands are on the PATH. */
export function detectAgents(): AgentName[] {
  const which = process.platform === "win32" ? "where" : "which";
  return AGENTS.filter((name) => {
    try {
      execFileSync(which, [COMMAND[name] ?? name], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
}

const MANUAL_URL = "https://doc.diatomic.app/mcp";

async function readJson(file: string): Promise<Record<string, unknown>> {
  if (!existsSync(file)) return {};
  const text = await readFile(file, "utf8");
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(
      `${file} isn't valid JSON (setup can't edit files with comments), so it was left alone. Fix it and run setup again, or add Diatomic there by hand: ${MANUAL_URL}`,
    );
  }
}

async function writeText(file: string, text: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, text, "utf8");
}

async function mergeJson(
  file: string,
  key: string,
  entry: Record<string, unknown>,
): Promise<"added" | "already"> {
  const json = await readJson(file);
  const servers = (json[key] ?? {}) as Record<string, unknown>;
  if (servers.diatomic) return "already";
  json[key] = { ...servers, diatomic: entry };
  await writeText(file, `${JSON.stringify(json, null, 2)}\n`);
  return "added";
}

/** Add Diatomic to one agent's project config. */
export async function setupAgent(
  project: string,
  agent: AgentName,
  server: string[] = [...SERVER_COMMAND],
): Promise<SetupChange[]> {
  const [command, ...args] = server;
  const file = join(project, CONFIG_FILE[agent]);
  const changes: SetupChange[] = [];
  if (agent === "codex") {
    const text = existsSync(file) ? await readFile(file, "utf8") : "";
    if (/^\[mcp_servers\.diatomic\]/m.test(text)) changes.push({ agent, file, status: "already" });
    else {
      const block = `[mcp_servers.diatomic]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;
      await writeText(
        file,
        `${text}${text && !text.endsWith("\n") ? "\n" : ""}${text ? "\n" : ""}${block}`,
      );
      changes.push({ agent, file, status: "added" });
    }
  } else if (agent === "opencode") {
    const status = await mergeJson(file, "mcp", {
      type: "local",
      command: server,
      enabled: true,
    });
    if (status === "added") {
      const json = await readJson(file);
      if (!json.$schema) {
        await writeText(
          file,
          `${JSON.stringify({ $schema: "https://opencode.ai/config.json", ...json }, null, 2)}\n`,
        );
      }
    }
    changes.push({ agent, file, status });
  } else {
    const entry = {
      command,
      args,
      // Pi tells the model about a server by its description, and finds its tools by it.
      ...(agent === "pi"
        ? {
            description:
              "Design, preview and check this project's UI components: live preview, accessibility checks, spacing and type scales, brand guidelines, token export",
          }
        : {}),
    };
    changes.push({ agent, file, status: await mergeJson(file, "mcpServers", entry) });
  }

  for (const [name, content] of [
    ["diatomic", SKILL],
    ["diatomic-brand-guidelines", BRAND_GUIDELINES_SKILL],
  ] as const) {
    const skillFile = join(project, skillsFolder(agent), name, "SKILL.md");
    if (existsSync(skillFile)) changes.push({ agent, file: skillFile, status: "already" });
    else {
      await writeText(skillFile, content);
      changes.push({ agent, file: skillFile, status: "added" });
    }
  }
  return changes;
}

/** `diatomic setup [claude|codex|opencode|gemini|antigravity|pi|all] [--build]`. `root` is the diatomic/ workspace to create. */
export async function setup(
  project: string,
  which: string | undefined,
  root?: string,
  options: { build?: boolean } = {},
): Promise<number> {
  const out = (line = "") => process.stdout.write(`${line}\n`);
  let agents: AgentName[];
  if (!which) {
    agents = detectAgents();
    if (!agents.length) {
      out(`No ${agentNames("or")} found on your PATH.`);
      out(
        `Name one to set it up anyway: diatomic setup claude (or ${[...AGENTS.slice(1), "all"].join(", ")}).`,
      );
      return 1;
    }
  } else if (which === "all") agents = [...AGENTS];
  else if ((AGENTS as readonly string[]).includes(which)) agents = [which as AgentName];
  else {
    process.stderr.write(`Unknown agent ${which}. Use ${AGENTS.join(", ")} or all.\n`);
    return 2;
  }
  // Agents share the skills in .agents/skills, so each file is listed once.
  const listed = new Set<string>();
  const server = serverCommand(undefined, undefined, { build: Boolean(options.build) });
  for (const agent of agents) {
    const changes = await setupAgent(project, agent, server);
    for (const c of changes) {
      if (listed.has(c.file)) continue;
      listed.add(c.file);
      out(
        `${c.status === "added" ? "✓ Added Diatomic to" : "· Already set up in"} ${relative(project, c.file)} (${LABEL[agent]})`,
      );
    }
  }
  // The workspace, so the preview starts as soon as the agent starts Diatomic.
  if (root) {
    const ws = await setupWorkspace(project, root);
    if (ws.imported) out(summarizeImport(ws.imported, project, root));
  }
  out();
  out("Start your agent in this folder and ask it to design something, for example:");
  out('  "Make the primary button feel more premium, and show me in Diatomic"');
  out("The live preview opens at http://127.0.0.1:4800 when your agent starts Diatomic.");
  if (agents.includes("codex"))
    out("Codex only reads .codex/config.toml in projects you've marked as trusted.");
  if (agents.includes("antigravity"))
    out(
      `The Antigravity CLI and IDE read .agents/mcp_config.json. For the app, add the same entry to ~/.gemini/config/mcp_config.json, with "-C", ${JSON.stringify(project)} at the end of its args.`,
    );
  const asks = agents.filter((a) => a === "gemini" || a === "pi").map((a) => LABEL[a]);
  if (asks.length)
    out(
      `${asks.join(" and ")} ${asks.length > 1 ? "ask" : "asks"} whether to trust this folder. Accept, or Diatomic won't start.`,
    );
  out("Run diatomic doctor if a component doesn't render.");
  return 0;
}
