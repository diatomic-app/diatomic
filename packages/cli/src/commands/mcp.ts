import { createDefaultTools, createDesignTools } from "@diatomic-app/agent";
import type { CliOptions } from "../args.js";
import { createShowTools } from "../component-show.js";
import { PREVIEW_INSTRUCTIONS } from "../mcp-core.js";
import { serveHttp, serveStdio } from "../mcp-server.js";
import { createPreviewManager, workspaceExists } from "../preview.js";
import { createBuildTools, runProjectBuild } from "../project-build.js";

/** `diatomic mcp`: serve Diatomic's tools to an MCP client over stdio, or HTTP with --http. */
export async function mcp(
  options: CliOptions,
  cwd: string,
  root: string,
  version: string,
): Promise<number> {
  // Over HTTP, only the stateless design tools: anyone who can reach the URL can call them.
  if (options.http) {
    const server = await serveHttp({
      version,
      tools: createDesignTools(),
      port: options.port,
      host: options.host,
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : options.port;
    process.stderr.write(`Diatomic MCP server at http://${options.host}:${port}/mcp\n`);
    await new Promise<void>((done) => {
      const stop = () => server.close(() => done());
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  }

  // Tools a project's CSS runs through, such as Tailwind's PostCSS plugin, look for its source in
  // the working directory, which isn't the project with -C.
  process.chdir(cwd);

  // Over stdio, stdout carries the protocol, so everything else goes to stderr.
  const log = (line: string) => process.stderr.write(`${line}\n`);
  if (options.build && options.preview) {
    const built = await runProjectBuild(cwd, { log });
    if (!built.ok) {
      log(`Continuing MCP startup after build failure (exit ${built.exitCode ?? "error"}).`);
    }
  }
  const preview = createPreviewManager({
    root,
    port: options.previewPort,
    host: "127.0.0.1",
    open: false,
    log,
  });
  if (options.preview && workspaceExists(root)) await preview.ensure();
  const design = {
    workspace: root,
    projectRoot: cwd,
    previewUrl: preview.url,
    ...(options.preview ? { onWorkspaceChange: preview.ensure, onFocus: preview.focus } : {}),
  };
  await serveStdio({
    version,
    onToolCall: preview.activity,
    ...(options.inPreview ? { instructions: PREVIEW_INSTRUCTIONS } : {}),
    tools: [
      ...(options.withFileTools
        ? createDefaultTools({ cwd, allowOutsideCwd: options.allowOutsideCwd, ...design })
        : createDesignTools(design)),
      ...createBuildTools({ project: cwd, log }),
      ...createShowTools({
        project: cwd,
        workspace: root,
        previewUrl: preview.url,
        canvas: options.inPreview,
      }),
    ],
  });
  await preview.close();
  return 0;
}
