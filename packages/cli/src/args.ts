import { DEFAULT_ANTHROPIC_MODEL, type Effort } from "@diatomic-app/agent";

export interface CliOptions {
  prompt?: string;
  model: string;
  effort: Effort;
  cwd: string;
  yolo: boolean;
  allowOutsideCwd: boolean;
  help: boolean;
  version: boolean;
}

const EFFORTS: readonly Effort[] = ["low", "medium", "high", "xhigh", "max"];

export const HELP = `Diatomic: you and the agent, a pair of atoms.

Usage:
  diatomic                 Start a chat in this folder
  diatomic -p "<prompt>"   Run one prompt, print the answer and exit

Options:
  -p, --print <prompt>     One-shot mode
  -m, --model <id>         Model (default ${DEFAULT_ANTHROPIC_MODEL}, or DIATOMIC_MODEL)
  -e, --effort <level>     low | medium | high | xhigh | max (default high)
  -C, --cwd <dir>          Folder to work in (default: current folder)
      --yolo               Run write, edit and bash without asking
      --allow-outside-cwd  Let file tools touch paths outside the folder
  -h, --help               Show this help
  -v, --version            Show the version

Credentials: run \`ant auth login\`, or set ANTHROPIC_API_KEY.

In a chat:
  Type while the agent works to steer it. Ctrl+C stops the current run;
  Ctrl+C twice at the prompt quits. Commands: /reset, /help, /exit.`;

export function parseArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): CliOptions {
  const options: CliOptions = {
    model: env.DIATOMIC_MODEL || DEFAULT_ANTHROPIC_MODEL,
    effort: "high",
    cwd: process.cwd(),
    yolo: false,
    allowOutsideCwd: false,
    help: false,
    version: false,
  };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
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
  if (options.prompt === undefined && rest.length > 0) options.prompt = rest.join(" ");
  return options;
}
