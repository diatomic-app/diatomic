/**
 * The design tools that compute from their arguments alone: render a component spec, check it
 * for accessibility, and export tokens. They import only @diatomic-app/design/core, so they run
 * anywhere, including the hosted MCP server on Cloudflare Workers. With a workspace, the
 * context fills in the saved theme, rule sets and specs (see components.ts).
 */

import {
  COMPONENT_SPEC_SCHEMA,
  checkComponent,
  exportComponentCss,
  exportCssVariables,
  exportDtcg,
  exportReact,
  instancesOf,
  type NormalizedSpec,
  normalizeSpec,
  renderInstance,
  THEME_SCHEMA,
  type Theme,
  type Thresholds,
  tokensFor,
  WCAG_AA,
} from "@diatomic-app/design/core";
import type { AgentTool, ToolResult } from "../types.js";
import { text } from "./text.js";

export interface SpecToolContext {
  /** The theme to use: the inline one, else the workspace's. Default: the inline one. */
  theme: (inline?: Partial<Theme>) => Promise<Partial<Theme>>;
  /** Accessibility thresholds. Default: WCAG 2.2 AA. */
  rules: () => Promise<Thresholds>;
  /** Look up a saved spec by name. Without it, specs must be inline. */
  savedSpec?: (name: string) => Promise<NormalizedSpec>;
  /** Every saved spec, for design_export. Without it, only a spec passed inline is exported. */
  savedSpecs?: () => Promise<NormalizedSpec[]>;
  /** A line linking to the preview, added to results. */
  previewLine?: (slug?: string) => string;
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};

const STATELESS: SpecToolContext = {
  theme: async (inline) => inline ?? {},
  rules: async () => WCAG_AA,
};

function json(value: unknown, extra = ""): ToolResult {
  return { ...text(`${JSON.stringify(value, null, 2)}${extra}`), details: value };
}

/** The view that shows component_render's result in Claude and ChatGPT, served by the MCP server. */
export const COMPONENT_VIEW_URI = "ui://diatomic/component.html";

/** component_render, component_check and design_export. */
export function createSpecTools(ctx: SpecToolContext = STATELESS): AgentTool[] {
  const specOrName = {
    spec: { ...COMPONENT_SPEC_SCHEMA, description: "The component spec, inline" },
    name: {
      type: "string" as const,
      description: "Name of a saved component, instead of an inline spec",
    },
    theme: { ...THEME_SCHEMA, description: "Theme to use instead of the workspace theme" },
  };
  const resolveSpec = async (args: { spec?: unknown; name?: string }) => {
    if (args.spec) return normalizeSpec(args.spec);
    if (args.name) {
      if (!ctx.savedSpec) throw new Error("No workspace: pass the spec inline");
      return ctx.savedSpec(args.name);
    }
    throw new Error("Pass spec or name");
  };

  return [
    {
      name: "component_render",
      label: "Render component",
      description:
        "Render a component spec in every variant and state with the theme. Returns the component's CSS, HTML for its instances, and any accessibility findings. Clients that support MCP Apps also show it to the user as a visual preview. Use it to check a design before saving it.",
      annotations: READ_ONLY,
      uiResource: COMPONENT_VIEW_URI,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const tokens = tokensFor(await ctx.theme(args.theme));
        const instances = instancesOf(spec, tokens).map((i) => ({
          id: i.id,
          html: renderInstance(spec, i, tokens),
        }));
        const result = {
          component: spec.slug,
          title: spec.name,
          kind: spec.kind,
          surface: tokens.color.surface,
          findings: checkComponent(spec, tokens, await ctx.rules()),
          css: exportComponentCss(spec, tokens),
          instances,
        };
        // The text is what the model reads. A button has 60 instances, and their HTML twice over
        // would pass clients' result limits (25,000 tokens in Claude), so the text holds the
        // HTML of one size in its first state. The rest differ only as the CSS says.
        const size = spec.variants.size.includes("md") ? "md" : spec.variants.size[0];
        const shown = instances.filter((i) => i.id.endsWith(`/${size}/${spec.states[0]}`));
        return {
          ...text(
            `${JSON.stringify({ ...result, instances: shown, allInstances: instances.map((i) => i.id) }, null, 2)}${ctx.previewLine?.(spec.slug) ?? ""}`,
          ),
          details: result,
        };
      },
    } as AgentTool<never>,
    {
      name: "component_check",
      label: "Check accessibility",
      description:
        "Check a component for accessibility problems in every variant and state: text and UI contrast, focus visibility, target size and accessible names (WCAG 2.2 AA, or stricter where the team's rule sets in diatomic/rules/ say so). Returns a list of findings, empty when it passes.",
      annotations: READ_ONLY,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const findings = checkComponent(
          spec,
          tokensFor(await ctx.theme(args.theme)),
          await ctx.rules(),
        );
        return json({
          component: spec.slug,
          passes: findings.every((f) => f.severity !== "error"),
          findings,
        });
      },
    } as AgentTool<never>,
    {
      name: "design_export",
      label: "Export tokens and components",
      description:
        "Export the design tokens as DTCG JSON (tokens.json) and CSS custom properties (tokens.css). Pass spec or name to export that component too, or neither to export every saved component when there is a workspace: their CSS (components.css), or with react: true a typed React component and stylesheet each (react/<name>.tsx and .css). Write the files into the project as they are.",
      annotations: READ_ONLY,
      parameters: {
        type: "object",
        properties: {
          ...specOrName,
          react: {
            type: "boolean",
            description: "Export the components as React (TSX) with their stylesheets",
          },
        },
        additionalProperties: false,
      },
      async execute(
        _id,
        args: { spec?: unknown; name?: string; theme?: Partial<Theme>; react?: boolean },
      ) {
        const tokens = tokensFor(await ctx.theme(args.theme));
        const specs = args.spec || args.name ? [await resolveSpec(args)] : await ctx.savedSpecs?.();
        if (args.react && !specs?.length)
          throw new Error("No component to export: pass spec, or save one first");
        const files: Record<string, string> = {
          "tokens.json": JSON.stringify(exportDtcg(tokens), null, 2),
          "tokens.css": exportCssVariables(tokens),
        };
        if (specs && args.react)
          for (const spec of specs)
            for (const [file, body] of Object.entries(exportReact(spec, tokens)))
              files[`react/${file}`] = body;
        else if (specs)
          files["components.css"] = specs.map((s) => exportComponentCss(s, tokens)).join("\n\n");
        return {
          ...text(
            Object.entries(files)
              .map(([f, body]) => `--- ${f}\n${body}`)
              .join("\n\n"),
          ),
          details: files,
        };
      },
    } as AgentTool<never>,
  ] as AgentTool[];
}
