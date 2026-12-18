import { DEFAULT_ANTHROPIC_MODEL, type Effort } from "@diatomic-app/agent";

export interface CliOptions {
  /**
   * "chat" (default, or one-shot with a prompt), "mcp" (serve tools to an MCP client), or
   * "login" / "logout" (save or forget an Anthropic API key).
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
  previewPort: number;
  /** Open the preview in the browser when it starts. */
  open: boolean;
  prompt?: string;
  /** diatomic preview <file or name>: the frame to show first. */
  focus?: string;
  /** diatomic setup <agent>: claude, codex, opencode, gemini, pi or all. */
  agent?: string;
  model: string;
  effort: Effort;
  cwd: string;
  yolo: boolean;
  allowOutsideCwd: boolean;
  help: boolean;
  /** --help-all: every command and option. */
  helpAll: boolean;
  version: boolean;
}

export type Command =
  "chat" | "mcp" | "preview" | "import" | "setup" | "doctor" | "login" | "logout";
const COMMANDS: readonly Command[] = [
  "mcp",
  "preview",
  "import",
  "setup",
  "doctor",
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
  diatomic doctor       Check this project can render in the preview
  diatomic mcp          Serve Diatomic to Claude Code, Codex or another MCP client
  diatomic login        Save your Anthropic API key

  -C <dir>              Work in another folder
  --yolo                Don't ask before writing files or running commands
  --no-open             Don't open the browser

All options: diatomic --help-all`;

/** Everything, for `diatomic --help-all`. */
export const HELP_ALL = `${HELP.slice(0, HELP.indexOf("\n\nAll options"))}

More commands:
  diatomic import       Pull the project's design tokens into diatomic/ again
  diatomic logout       Forget the saved API key
  diatomic mcp --http   Serve the design tools over Streamable HTTP at /mcp
                        (--port <n>, default 3333 or PORT; --host <addr>, default 127.0.0.1)

More options:
  -m, --model <id>      Model (default ${DEFAULT_ANTHROPIC_MODEL}, or DIATOMIC_MODEL)
  -e, --effort <level>  low | medium | high | xhigh | max (default high)
  --no-preview          Don't start the preview with a chat or mcp
  --preview-port <n>    Preview port (default 4800)
  --allow-outside-cwd   Let file tools reach outside the folder
  --with-file-tools     mcp: also serve read, write, edit and bash (stdio only)
  -v, --version         Show the version

Credentials: diatomic login, ANTHROPIC_API_KEY, or \`ant auth login\`.
In a chat: type while the agent works to steer it. Ctrl+C stops a run, twice quits.
Chat commands: /reset, /help, /exit.`;

export function parseArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  const options: CliOptions = {
    command: "chat",
    withFileTools: false,
    http: false,
    port: Number(env.PORT) || 3333,
    host: "127.0.0.1",
    preview: true,
    previewPort: 4800,
    open: true,
    model: env.DIATOMIC_MODEL || DEFAULT_ANTHROPIC_MODEL,
    effort: "high",
    cwd: process.cwd(),
    yolo: false,
    allowOutsideCwd: false,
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
      case "-m":
      case "--model":
        options.model = value();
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
      case "--no-preview":
        options.preview = false;
        break;
      case "--no-open":
        options.open = false;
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
  if (options.command === "setup" && rest.length === 1 && options.prompt === undefined) {
    options.agent = rest.pop() as string;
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
