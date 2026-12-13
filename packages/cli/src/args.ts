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
  /** import: replace hand-written specs with the same name. */
  overwrite: boolean;
  prompt?: string;
  model: string;
  effort: Effort;
  cwd: string;
  yolo: boolean;
  allowOutsideCwd: boolean;
  help: boolean;
  version: boolean;
}

export type Command = "chat" | "mcp" | "preview" | "import" | "login" | "logout";
const COMMANDS: readonly Command[] = ["mcp", "preview", "import", "login", "logout"];
const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export const HELP = `Diatomic: you and the agent, a pair of atoms.

Usage:
  diatomic                 Start a chat in this folder
  diatomic -p "<prompt>"   Run one prompt, print the answer and exit
  diatomic preview         Show every component, variant and state in your browser,
                           with accessibility problems pinned, updating live.
                           The first run pulls tokens and components from the project
  diatomic import          Pull design tokens and components from this project into
                           diatomic/ again (--overwrite replaces hand-written specs)
  diatomic login           Save your Anthropic API key for Diatomic
  diatomic logout          Forget the saved key
  diatomic mcp             Serve Diatomic's tools to an MCP client over stdio
                           (Claude Code: claude mcp add diatomic -- diatomic mcp)
  diatomic mcp --http      Serve them over Streamable HTTP at /mcp

Options:
  -p, --print <prompt>     One-shot mode
  -m, --model <id>         Model (default ${DEFAULT_ANTHROPIC_MODEL}, or DIATOMIC_MODEL)
  -e, --effort <level>     low | medium | high | xhigh | max (default high)
  -C, --cwd <dir>          Folder to work in (default: current folder)
      --yolo               Run write, edit and bash without asking
      --allow-outside-cwd  Let file tools touch paths outside the folder
      --with-file-tools    mcp: also serve read, write, edit and bash (stdio only)
      --no-preview         Don't start the browser preview (chat, mcp)
      --preview-port <n>   Preview port (default 4800)
      --no-open            Don't open the preview in the browser
      --port <n>           mcp --http: port (default 3333, or PORT)
      --host <addr>        mcp --http: address (default 127.0.0.1)
  -h, --help               Show this help
  -v, --version            Show the version

Credentials: run \`diatomic login\`, or set ANTHROPIC_API_KEY, or run \`ant auth login\`.

In a chat:
  Type while the agent works to steer it. Ctrl+C stops the current run;
  Ctrl+C twice at the prompt quits. Commands: /reset, /help, /exit.`;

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
    overwrite: false,
    open: true,
    model: env.DIATOMIC_MODEL || DEFAULT_ANTHROPIC_MODEL,
    effort: "high",
    cwd: process.cwd(),
    yolo: false,
    allowOutsideCwd: false,
    help: false,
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
      case "--overwrite":
        options.overwrite = true;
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
      case "-v":
      case "--version":
        options.version = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`Unknown option ${arg}. Run diatomic --help.`);
        rest.push(arg);
    }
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
