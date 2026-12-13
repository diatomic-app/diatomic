import { relative } from "node:path";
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
  const kept = result.kept.length ? ` Kept your own specs for ${result.kept.join(", ")}.` : "";
  return `${found}${theme}\nSaved ${result.saved.length} components to ${relative(cwd, root) || "."}/.${kept}`;
}

/** `diatomic import`: pull the project's tokens and components into diatomic/ again. */
export async function importCommand(
  options: CliOptions,
  cwd: string,
  root: string,
): Promise<number> {
  const result = await importProject(cwd, root, { overwrite: options.overwrite });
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
