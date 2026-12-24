/**
 * component_show: one of the project's own components, shown in the chat. Clients with MCP Apps
 * run it live in the conversation (live-view.ts); the others get a picture of it.
 */

import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@diatomic-app/agent";
import {
  bundleComponent,
  type CanvasDrawing,
  type ComponentBundle,
  clearDrawings,
  frameDocument,
  loadDrawings,
} from "@diatomic-app/design";
import { FRAME_META, FRAME_TOOL } from "./live-view.js";
import { LIVE_VIEW_URI, type McpToolResult } from "./mcp-core.js";
import { findChrome, screenshot } from "./screenshot.js";

export interface ShowOptions {
  /** The project's root folder. */
  project: string;
  /** Its diatomic/ workspace. */
  workspace: string;
  /** Where the browser preview runs, if it's running. */
  previewUrl?: () => string | undefined;
  /** The agent is answering in the browser preview's chat, next to its canvas. */
  canvas?: boolean;
}

interface ShowArgs {
  component: string;
  usage?: string;
  mode?: "light" | "dark";
  image?: boolean;
}

/** Results over this go to the view through a second call: clients drop larger ones (1 MiB). */
const MAX_META = 900_000;
/** Claude's limit for a tool with a view is 8 MiB. */
const MAX_FRAME = 8_000_000;
const KEPT = 6;

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};

const PARAMETERS = {
  type: "object" as const,
  properties: {
    component: {
      type: "string" as const,
      description:
        "Component name, source file relative to the project, or page route, e.g. Button, src/components/ui/button.tsx or /settings",
    },
    usage: {
      type: "string" as const,
      description:
        'For a component that needs composing (dialog, select, tabs, sidebar) or specific props: a TSX module whose default export renders it, with imports, e.g. import { Button } from "@/components/ui/button"; export default () => <Button>Save</Button>. Import only packages and the project\'s own modules. React, Preact and Solid only.',
    },
    mode: {
      type: "string" as const,
      enum: ["light", "dark"],
      description: "Colour mode. Default: the app's own theme, or light.",
    },
    image: {
      type: "boolean" as const,
      description:
        "Also return a picture, to look at the result yourself. Clients that can't show the live view always get one.",
    },
  },
  required: ["component"],
  additionalProperties: false,
};

export function createShowTools(options: ShowOptions): AgentTool[] {
  // The pages the view may still ask for, latest last.
  const kept = new Map<string, string>();
  const build = async (args: ShowArgs): Promise<{ bundle: ComponentBundle; html: string }> => {
    const bundle = await bundleComponent({
      project: options.project,
      workspace: options.workspace,
      component: args.component,
      ...(args.usage ? { usage: args.usage } : {}),
    });
    const html = frameDocument(bundle);
    if (html.length > MAX_FRAME)
      throw new Error(
        `${bundle.name} is ${(html.length / 1e6).toFixed(1)} MB with its packages and images, too big to show in the chat. Open it in the browser preview instead.`,
      );
    return { bundle, html };
  };
  let count = 0;

  const show = {
    name: "component_show",
    label: "Show component",
    description: options.canvas
      ? "Look at one of the project's own components or pages yourself, as a picture rendered from its source with the project's styles. Nothing appears in the chat: the user sees the component on the canvas, which updates by itself when its files change. Use it to check your work after a change. Renders every variant, its stories or saved examples, or the usage you pass."
      : "Show one of the project's own components or pages, rendered from its source with the project's styles: to the user, live in the chat, where the app supports it, else as a picture for you. The result says what the user sees. Renders every variant, its stories or saved examples, or the usage you pass. Use it whenever the user asks to see a component, and after you change one. No browser preview needed. Call it again after an edit to show the new version.",
    annotations: READ_ONLY,
    // Live views are for coding agents' own chats: beside the canvas they'd repeat it.
    ...(options.canvas ? {} : { uiResource: LIVE_VIEW_URI }),
    parameters: PARAMETERS,
    async execute(_id: string, args: ShowArgs): Promise<McpToolResult> {
      const { bundle, html } = await build(args);
      const id = `${bundle.slug}-${++count}`;
      kept.set(id, html);
      for (const old of [...kept.keys()].slice(0, -KEPT)) kept.delete(old);

      const variants = Object.entries(bundle.props).map(([k, v]) => `${k}: ${v.join(", ")}`);
      const url = options.previewUrl?.();
      const about = [
        `${bundle.name} (${bundle.file})`,
        ...(variants.length ? [`Variants: ${variants.join("; ")}`] : []),
        ...(url ? [`Browser preview: ${url}#${bundle.slug}`] : []),
      ].join("\n");
      const picture = async (): Promise<McpToolResult["content"]> => {
        const chrome = findChrome();
        if (!chrome)
          return [
            {
              type: "text",
              text: "No picture: that needs Chrome, Edge, Brave or Chromium on this computer (or DIATOMIC_CHROME set to one).",
            },
          ];
        try {
          const shot = await screenshot(chrome, html, {
            ...(args.mode ? { mode: args.mode } : {}),
            page: bundle.route !== undefined,
          });
          const problems = [...shot.errors, ...shot.findings];
          let snapshotPath: string | undefined;
          try {
            const dir = join(tmpdir(), "diatomic-snapshots");
            await mkdir(dir, { recursive: true });
            snapshotPath = join(dir, `${id}.png`);
            await writeFile(snapshotPath, Buffer.from(shot.data, "base64"));
          } catch {
            snapshotPath = undefined;
          }
          const notes = [
            ...(snapshotPath ? [`Snapshot: ${snapshotPath}`] : []),
            ...(snapshotPath && url ? [`Snapshot URL: ${url}api/snapshots/${id}.png`] : []),
            ...(problems.length ? [`Found while rendering:\n${problems.join("\n")}`] : []),
          ];
          return [
            { type: "image", data: shot.data, mimeType: shot.mimeType },
            ...(notes.length ? [{ type: "text" as const, text: notes.join("\n") }] : []),
          ];
        } catch (error) {
          return [{ type: "text", text: `No picture: ${(error as Error).message}` }];
        }
      };
      const text = { type: "text" as const, text: about };
      // No structured data here: some clients give their model that in place of the picture.
      if (options.canvas)
        return {
          content: [text],
          details: undefined,
          noView: `Only you see this picture. The user sees ${bundle.name} on the canvas next to this chat, live from its source, without anything from usage. Don't say it's shown above or in the chat.`,
          picture,
          alwaysPicture: true,
        };
      return {
        content: [text],
        details: {
          id,
          component: bundle.name,
          file: bundle.file,
          ...(bundle.route ? { route: bundle.route } : {}),
          ...(variants.length ? { variants } : {}),
          ...(args.mode ? { mode: args.mode } : {}),
          ...(url ? { preview: `${url}#${bundle.slug}` } : {}),
          request: { ...args, id },
        },
        view: {
          said: "It's shown to the user in the chat, live. If it fails to render there, the view reports why. If it shows nothing or needs a provider, call this again with usage that composes it.",
          ...(JSON.stringify(html).length <= MAX_META ? { meta: { [FRAME_META]: { html } } } : {}),
        },
        noView:
          "This app shows no live view, and the user may not see this picture. Say what it looks like (or share the Snapshot file / Snapshot URL if the host can display it), and don't say it's shown above.",
        picture,
        ...(args.image ? { alwaysPicture: true } : {}),
      };
    },
  };
  const drawingsGet = {
    name: "drawings_get",
    label: "Get canvas drawings",
    description:
      "Read the user's freehand drawings/sketches pinned to component frames in the live preview, and render a composite screenshot of each component with its drawing overlaid so you can see what the user sketched or circled.",
    annotations: READ_ONLY,
    parameters: {
      type: "object" as const,
      properties: {
        component: {
          type: "string" as const,
          description: "Optional component name, slug, or file to filter drawings.",
        },
        clear: {
          type: "boolean" as const,
          description: "Clear matching drawings after reading (default false).",
        },
      },
      additionalProperties: false,
    },
    async execute(
      _id: string,
      args: { component?: string; clear?: boolean },
    ): Promise<McpToolResult> {
      const all = await loadDrawings(options.workspace);
      const q = args.component?.trim().toLowerCase();
      const matched = q
        ? all.filter(
            (d) =>
              d.slug.toLowerCase() === q ||
              d.frameName?.toLowerCase() === q ||
              d.frameFile?.toLowerCase().includes(q),
          )
        : all;
      if (!matched.length) {
        return {
          content: [{ type: "text", text: "No drawings on the canvas." }],
          details: { drawings: [] },
        };
      }
      const recent = matched.slice(-3);
      const chrome = findChrome();
      const url = options.previewUrl?.();
      const content: McpToolResult["content"] = [];
      const summaryLines: string[] = [];

      for (const d of recent) {
        const lines = [
          `[${d.id}] ${d.frameName || d.slug} (${d.slug}) — ${d.strokes.length} stroke(s), ${d.width}x${d.height}`,
          ...(d.frameFile ? [`  file: ${d.frameFile}`] : []),
          ...(d.note ? [`  note: "${d.note}"`] : []),
          ...(url ? [`  preview: ${url}#${d.slug}`] : []),
        ];
        if (chrome) {
          try {
            const { bundle, html } = await build({ component: d.slug });
            const overlay = renderDrawingSvg(d);
            const annotated = html.includes("</body>")
              ? html.replace("</body>", `${overlay}</body>`)
              : `${html}${overlay}`;
            const shot = await screenshot(chrome, annotated, {
              page: bundle.route !== undefined,
            });
            let snapshotPath: string | undefined;
            try {
              const dir = join(tmpdir(), "diatomic-snapshots");
              await mkdir(dir, { recursive: true });
              snapshotPath = join(dir, `${d.id}.png`);
              await writeFile(snapshotPath, Buffer.from(shot.data, "base64"));
            } catch {
              snapshotPath = undefined;
            }
            if (snapshotPath) lines.push(`  snapshot: ${snapshotPath}`);
            if (snapshotPath && url) lines.push(`  snapshotUrl: ${url}api/snapshots/${d.id}.png`);
            content.push({ type: "image", data: shot.data, mimeType: shot.mimeType });
          } catch (error) {
            lines.push(`  screenshotError: ${(error as Error).message}`);
          }
        }
        summaryLines.push(lines.join("\n"));
      }
      if (args.clear) {
        const slugs = new Set(matched.map((d) => d.slug));
        for (const slug of slugs) await clearDrawings(options.workspace, slug);
      }
      content.unshift({ type: "text", text: summaryLines.join("\n\n") });
      return {
        content,
        details: { drawings: recent },
      };
    },
  };

  if (options.canvas) return [show, drawingsGet] as unknown as AgentTool[];
  return [
    show,
    drawingsGet,
    {
      name: FRAME_TOOL,
      label: "Load component",
      description: "Used by the component view to load its page.",
      annotations: READ_ONLY,
      viewOnly: true,
      parameters: {
        ...PARAMETERS,
        properties: { ...PARAMETERS.properties, id: { type: "string" as const } },
      },
      // The id's page if it's still kept, else built again: an old chat, reopened.
      async execute(_id, args: ShowArgs & { id?: string }): Promise<McpToolResult> {
        const html = (args.id && kept.get(args.id)) || (await build(args)).html;
        return {
          content: [{ type: "text", text: "Loaded" }],
          details: { html },
        };
      },
    } as AgentTool<never> & { viewOnly: true },
  ] as unknown as AgentTool[];
}

function renderDrawingSvg(d: CanvasDrawing): string {
  const escAttr = (v: string) =>
    v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paths = d.strokes
    .map((s) => {
      const path = s.points
        .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(" ");
      return `<path d="${path}" fill="none" stroke="${escAttr(s.color || "#ef4444")}" stroke-width="${s.width || 3}" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${d.width} ${d.height}" preserveAspectRatio="none" style="position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:2147483647">${paths}</svg>`;
}
