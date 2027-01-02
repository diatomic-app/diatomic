import {
  DEFAULT_ANTHROPIC_MODEL,
  type Effort,
  PROVIDER_IDS,
  type ProviderId,
} from "@diatomic-app/agent";
import { normalizeProviderId } from "./config.js";

export interface CliOptions {
  /**
   * "chat" (default, or one-shot with a prompt), "mcp" (serve tools to an MCP client), or
   * "login" / "logout" (save or forget provider API keys).
   */
  command: Command;
  /** mcp: also serve read, write, edit and bash. */
  withFileTools: boolean;
  /** mcp: serve over Streamable HTTP instead of stdio. */
  http: boolean;
  port: number;
  host: string;
  /** Start the browser preview (chat and mcp). */
  preview: boolean;
  /** Set by `diatomic preview` for its chat's agent: the canvas is next to the conversation. */
  inPreview: boolean;
  previewPort: number;
  /** Open the preview in the browser when it starts. */
  open: boolean;
  /** Run the project's package.json build script before starting preview (or add --build in setup). */
  build: boolean;
  prompt?: string;
  /** diatomic preview <file or name>: the frame to show first. */
  focus?: string;
  /** diatomic setup <agent>: claude, codex, opencode, gemini, antigravity, pi or all. */
  agent?: string;
  /** Model provider: anthropic (claude), openrouter, openai, gemini, or custom. */
  provider?: ProviderId;
  /** Custom OpenAI-compatible base URL (--base-url or DIATOMIC_BASE_URL). */
  baseUrl?: string;
  model: string;
  /** True when the user explicitly passed -m/--model or DIATOMIC_MODEL. */
  modelExplicit: boolean;
  effort: Effort;
  cwd: string;
  yolo: boolean;
  allowOutsideCwd: boolean;
  /** diatomic doctor --fix: apply safe automatic fixes. */
  fix: boolean;
  /** diatomic mocks [component] --overwrite --dry-run */
  overwrite: boolean;
  dryRun: boolean;
  mockTarget?: string;
  help: boolean;
  /** --help-all: every command and option. */
  helpAll: boolean;
  version: boolean;
}

export type Command =
  | "chat"
  | "mcp"
  | "preview"
  | "import"
  | "mocks"
  | "setup"
  | "doctor"
  | "status"
  | "login"
  | "logout";
const COMMANDS: readonly Command[] = [
  "mcp",
  "preview",
  "import",
  "mocks",
  "setup",
  "doctor",
  "status",
  "login",
  "logout",
];
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

/** What `diatomic --help` shows: the few things most people need. */
export const HELP = `diatomic: design with an agent, previewed live in your browser.

  diatomic              Chat with the agent in this folder
  diatomic "<prompt>"   Run one prompt and exit
  diatomic preview [file]  Open the live preview, on that component or page
  diatomic setup        Use Diatomic from Claude Code, Codex, OpenCode, Gemini CLI or Pi here
  diatomic doctor [--fix]  Check this project and apply automatic fixes
  diatomic mcp          Serve Diatomic to Claude Code, Codex or another MCP client
  diatomic login        Save an API key (Claude, OpenRouter, OpenAI, Gemini, or custom)

  -C <dir>              Work in another folder
  --yolo                Don't ask before writing files or running commands
  --no-open             Don't open the browser

All options: diatomic --help-all`;

/** Everything, for `diatomic --help-all`. */
export const HELP_ALL = `${HELP.slice(0, HELP.indexOf("\n\nAll options"))}

More commands:
  diatomic status       Show connected agent/model, configured coding agents, and what's loaded
  diatomic import       Pull the project's design tokens into diatomic/ again
  diatomic mocks [name] Generate mock examples from specs/usages into diatomic/examples/
                        (--overwrite to regenerate existing, --dry-run to preview)
  diatomic logout [provider]  Forget saved API key(s)
  diatomic mcp --http   Serve the design tools over Streamable HTTP at /mcp
                        (--port <n>, default 3333 or PORT; --host <addr>, default 127.0.0.1)

More options:
  --fix                 doctor: apply safe automatic fixes (init workspace, run setup)
  --provider <name>     claude | openrouter | openai | gemini | custom (or DIATOMIC_PROVIDER)
  --base-url <url>      OpenAI-compatible API base URL (or DIATOMIC_BASE_URL)
  -m, --model <id>      Model (default per provider, or DIATOMIC_MODEL)
  -e, --effort <level>  low | medium | high | xhigh | max (default high)
  --no-preview          Don't start the preview with a chat or mcp
  --build               Run the project's build script before preview (or enable it in setup/mcp)
  --preview-port <n>    Preview port (default 4800)
  --allow-outside-cwd   Let file tools reach outside the folder
  --with-file-tools     mcp: also serve read, write, edit and bash (stdio only)
  -v, --version         Show the version

Credentials: diatomic login, ANTHROPIC_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, or \`ant auth login\`.
In a chat: type while the agent works to steer it. Ctrl+C stops a run, twice quits.
Chat commands: /history, /reset, /help, /exit.`;

function parseProvider(raw: string, flag: string): ProviderId {
  const id = normalizeProviderId(raw);
  if (!id) {
    throw new Error(`${flag} must be one of ${PROVIDER_IDS.join(", ")} (or claude)`);
  }
  return id;
}

export function parseArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  const envProvider = env.DIATOMIC_PROVIDER
    ? parseProvider(env.DIATOMIC_PROVIDER, "DIATOMIC_PROVIDER")
    : undefined;
  const options: CliOptions = {
    command: "chat",
    withFileTools: false,
    http: false,
    port: Number(env.PORT) || 3333,
    host: "127.0.0.1",
    preview: true,
    inPreview: false,
    previewPort: 4800,
    open: true,
    build: false,
    ...(envProvider ? { provider: envProvider } : {}),
    ...(env.DIATOMIC_BASE_URL ? { baseUrl: env.DIATOMIC_BASE_URL } : {}),
    model: env.DIATOMIC_MODEL || DEFAULT_ANTHROPIC_MODEL,
    modelExplicit: Boolean(env.DIATOMIC_MODEL),
    effort: "high",
    cwd: process.cwd(),
    yolo: false,
    allowOutsideCwd: false,
    fix: false,
    overwrite: false,
    dryRun: false,
    help: false,
    helpAll: false,
    version: false,
  };
  const rest: string[] = [];
  let start = 0;
  if (COMMANDS.includes(argv[0] as Command)) {
    options.command = argv[0] as Command;
    start = 1;
  }
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i] as string;
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    switch (arg) {
      case "-p":
      case "--print":
        options.prompt = value();
        break;
      case "--provider":
        options.provider = parseProvider(value(), "--provider");
        break;
      case "--base-url":
        options.baseUrl = value();
        break;
      case "-m":
      case "--model":
        options.model = value();
        options.modelExplicit = true;
        break;
      case "-e":
      case "--effort": {
        const effort = value();
        if (!EFFORTS.includes(effort as Effort)) {
          throw new Error(`--effort must be one of ${EFFORTS.join(", ")}`);
        }
        options.effort = effort as Effort;
        break;
      }
      case "-C":
      case "--cwd":
        options.cwd = value();
        break;
      case "--yolo":
        options.yolo = true;
        break;
      case "--allow-outside-cwd":
        options.allowOutsideCwd = true;
        break;
      case "--fix":
        options.fix = true;
        break;
      case "--overwrite":
        options.overwrite = true;
        break;
      case "--dry-run":
        options.dryRun = true;
        break;
      case "--with-file-tools":
        options.withFileTools = true;
        break;
      case "--http":
        options.http = true;
        break;
      case "--port": {
        const port = Number(value());
        if (!Number.isInteger(port) || port < 0 || port > 65535)
          throw new Error("--port must be a port number");
        options.port = port;
        break;
      }
      case "--in-preview":
        options.inPreview = true;
        options.preview = false;
        break;
      case "--no-preview":
        options.preview = false;
        break;
      case "--no-open":
        options.open = false;
        break;
      case "--build":
        options.build = true;
        break;
      case "--preview-port": {
        const port = Number(value());
        if (!Number.isInteger(port) || port < 0 || port > 65535)
          throw new Error("--preview-port must be a port number");
        options.previewPort = port;
        break;
      }
      case "--host":
        options.host = value();
        break;
      case "-h":
      case "--help":
        options.help = true;
        break;
      case "--help-all":
        options.help = true;
        options.helpAll = true;
        break;
      case "-v":
      case "--version":
        options.version = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}. Run diatomic --help.`);
        rest.push(arg);
    }
  }
  if (options.command === "preview" && rest.length === 1 && options.prompt === undefined) {
    options.focus = rest.pop() as string;
  }
  if (options.command === "mocks" && rest.length === 1 && options.prompt === undefined) {
    options.mockTarget = rest.pop() as string;
  }
  if (options.command === "setup" && rest.length === 1 && options.prompt === undefined) {
    options.agent = rest.pop() as string;
  }
  if (
    (options.command === "login" || options.command === "logout") &&
    rest.length === 1 &&
    options.prompt === undefined
  ) {
    options.provider = parseProvider(rest.pop() as string, `diatomic ${options.command}`);
  }
  if (options.command !== "chat" && (rest.length > 0 || options.prompt !== undefined)) {
    throw new Error(`diatomic ${options.command} takes no prompt`);
  }
  if (options.http && options.withFileTools) {
    throw new Error(
      "--with-file-tools only works over stdio: never serve file or shell tools over HTTP",
    );
  }
  if (options.prompt === undefined && rest.length > 0) options.prompt = rest.join(" ");
  return options;
}
