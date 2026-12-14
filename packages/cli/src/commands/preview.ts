import { dirname, relative, resolve } from "node:path";

/** A file argument, relative to the project (the folder diatomic/ is in); a bare name as is. */
function focusOf(cwd: string, root: string, focus: string): string {
  return /[\\/.]/.test(focus) ? relative(dirname(root), resolve(cwd, focus)) : focus;
}

import { type ImportResult, importProject, setupWorkspace } from "@diatomic-app/design";
import type { CliOptions } from "../args.js";
import { createPreviewManager } from "../preview.js";
import { dim } from "../render.js";

/** One short summary of an import. The agent's project_scan tool gives the full detail. */
export function summarizeImport(result: ImportResult, cwd: string, root: string): string {
  const { scan } = result;
  const sources = [...new Set(Object.values(scan.themeSources).map((s) => s.split(" in ").pop()))];
  const found = `Found ${scan.tokens.length} tokens and ${scan.components.length} components in ${scan.filesScanned} files.`;
  const theme = sources.length ? ` Theme from ${sources.join(", ")}.` : "";
  const removed = result.removed.length
    ? ` Removed ${result.removed.length} stand-ins from an older import.`
    : "";
  return `${found}${theme}\nSaved the theme to ${relative(cwd, root) || "."}/. The preview renders your components from source.${removed}`;
}

/** `diatomic import`: pull the project's design tokens into diatomic/ again. */
export async function importCommand(cwd: string, root: string): Promise<number> {
  const result = await importProject(cwd, root);
  process.stdout.write(`${summarizeImport(result, cwd, root)}\n`);
  return 0;
}

/** `diatomic preview`: set up diatomic/ on the first run, then serve the live preview. */
export async function preview(options: CliOptions, cwd: string, root: string): Promise<number> {
  const setup = await setupWorkspace(cwd, root);
  if (setup.imported) process.stdout.write(`${summarizeImport(setup.imported, cwd, root)}\n`);
  else if (setup.created)
    process.stdout.write(
      `No tokens or components found here, so ${relative(cwd, root)}/ starts with a few starters.\n`,
    );
  const server = createPreviewManager({
    root,
    port: options.previewPort,
    host: options.host,
    open: options.open,
    ...(options.focus ? { focus: focusOf(cwd, root, options.focus) } : {}),
    log: (line) => process.stdout.write(`${line}\n`),
  });
  await server.ensure();
  if (!server.url()) return 1;
  process.stdout.write(dim("Updates live as you or the agent edit diatomic/. Ctrl+C to stop.\n"));
  await new Promise<void>((done) => {
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
  });
  await server.close();
  return 0;
}
