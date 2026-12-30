/**
 * Run the project's package build script (e.g. `pnpm run build`) before starting the preview or
 * on demand from an MCP client via `project_build`.
 */

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentTool } from "@diatomic-app/agent";

export type PackageManager = "pnpm" | "yarn" | "bun" | "npm";

export interface BuildResult {
  ok: boolean;
  /** The command that ran, or empty string when skipped. */
  command: string;
  /** True when no matching script was found in package.json. */
  skipped?: boolean;
  exitCode: number | null;
  /** Tail of combined stdout/stderr output. */
  output: string;
}

const MAX_OUTPUT = 4000;

/** Detect the project's package manager from its lockfile. */
export function detectPackageManager(project: string): PackageManager {
  if (existsSync(join(project, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(project, "yarn.lock"))) return "yarn";
  if (existsSync(join(project, "bun.lockb")) || existsSync(join(project, "bun.lock"))) return "bun";
  return "npm";
}

function readScripts(project: string): Record<string, string> {
  const file = join(project, "package.json");
  if (!existsSync(file)) return {};
  try {
    const pkg = JSON.parse(readFileSync(file, "utf8")) as { scripts?: Record<string, unknown> };
    const out: Record<string, string> = {};
    if (pkg.scripts && typeof pkg.scripts === "object") {
      for (const [k, v] of Object.entries(pkg.scripts)) {
        if (typeof v === "string") out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

/** Whether package.json defines the given script (defaults to "build"). */
export function hasBuildScript(project: string, script = "build"): boolean {
  return Object.hasOwn(readScripts(project), script);
}

/** Tail text to at most MAX_OUTPUT characters. */
function tail(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length <= MAX_OUTPUT) return trimmed;
  return `…\n${trimmed.slice(-MAX_OUTPUT)}`;
}

/**
 * Run a script from the project's package.json using its detected package manager.
 * When `script` isn't defined in package.json, returns `{ ok: true, skipped: true }`.
 */
export async function runProjectBuild(
  project: string,
  options: {
    script?: string;
    log?: (line: string) => void;
    signal?: AbortSignal;
    /** Require the script to exist instead of skipping cleanly. */
    requireScript?: boolean;
  } = {},
): Promise<BuildResult> {
  const script = options.script?.trim() || "build";
  const scripts = readScripts(project);
  if (!Object.hasOwn(scripts, script)) {
    const message = existsSync(join(project, "package.json"))
      ? `No "${script}" script in package.json${options.requireScript ? "." : "; skipping build."}`
      : `No package.json in ${project}${options.requireScript ? "." : "; skipping build."}`;
    options.log?.(message);
    return {
      ok: !options.requireScript,
      command: "",
      skipped: true,
      exitCode: options.requireScript ? 1 : 0,
      output: message,
    };
  }

  const pm = detectPackageManager(project);
  const args = pm === "yarn" && script === "build" ? ["build"] : ["run", script];
  const command = `${pm} ${args.join(" ")}`;
  options.log?.(`Building project: ${command}`);

  return new Promise<BuildResult>((done) => {
    let output = "";
    const append = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      output += text;
      if (output.length > MAX_OUTPUT * 4) output = output.slice(-MAX_OUTPUT * 2);
    };

    const child = spawn(pm, args, {
      cwd: project,
      stdio: ["ignore", "pipe", "pipe"],
      shell: process.platform === "win32",
    });

    const onAbort = () => {
      child.kill("SIGTERM");
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      append(chunk);
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line) options.log?.(line);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      append(chunk);
      for (const line of chunk.toString("utf8").split(/\r?\n/)) {
        if (line) options.log?.(line);
      }
    });

    child.once("error", (error) => {
      options.signal?.removeEventListener("abort", onAbort);
      done({
        ok: false,
        command,
        exitCode: null,
        output: tail(output ? `${output}\n${error.message}` : error.message),
      });
    });

    child.once("close", (code) => {
      options.signal?.removeEventListener("abort", onAbort);
      done({
        ok: code === 0,
        command,
        exitCode: code,
        output: tail(output),
      });
    });
  });
}

/** MCP tool allowing agents to run the project's package build script on demand. */
export function createBuildTools(options: {
  project: string;
  log?: (line: string) => void;
}): AgentTool[] {
  const buildTool: AgentTool = {
    name: "project_build",
    label: "Build project",
    description:
      'Run a build script from the project\'s package.json (default: "build") using its detected package manager (pnpm, yarn, bun or npm). Use this when components fail to render because workspace packages or generated assets have not been built yet.',
    parameters: {
      type: "object",
      properties: {
        script: {
          type: "string",
          description: 'Script name in package.json to run. Defaults to "build".',
        },
      },
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      openWorldHint: false,
      idempotentHint: true,
    },
    async execute(_id, rawArgs, signal) {
      const script =
        rawArgs &&
        typeof rawArgs === "object" &&
        typeof (rawArgs as { script?: unknown }).script === "string"
          ? (rawArgs as { script: string }).script
          : "build";
      const result = await runProjectBuild(options.project, {
        script,
        requireScript: true,
        ...(options.log ? { log: options.log } : {}),
        ...(signal ? { signal } : {}),
      });
      if (result.skipped) {
        return {
          content: [{ type: "text", text: result.output }],
          isError: true,
        };
      }
      const header = result.ok
        ? `Build succeeded: ${result.command}`
        : `Build failed (exit ${result.exitCode ?? "error"}): ${result.command}`;
      const text = result.output ? `${header}\n\n${result.output}` : header;
      return {
        content: [{ type: "text", text }],
        details: { ok: result.ok, command: result.command, exitCode: result.exitCode },
        isError: !result.ok,
      };
    },
  };
  return [buildTool];
}
