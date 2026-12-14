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
  instancesOf,
  type NormalizedSpec,
  normalizeSpec,
  renderInstance,
  THEME_SCHEMA,
  type Theme,
  type Thresholds,
  type Tokens,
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
  /** More files for design_export, such as the workspace's component CSS. */
  extraFiles?: (tokens: Tokens) => Promise<Record<string, string>>;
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
        "Render a component spec in every variant and state with the theme. Returns HTML for each instance, the component's CSS, and any accessibility findings. Use it to check a design before saving it.",
      annotations: READ_ONLY,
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
          findings: checkComponent(spec, tokens, await ctx.rules()),
          css: exportComponentCss(spec, tokens),
          instances,
        };
        return json(result, ctx.previewLine?.(spec.slug) ?? "");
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
      label: "Export tokens",
      description:
        "Export the design tokens as DTCG JSON (tokens.json) and CSS custom properties (tokens.css), plus CSS for every saved component when there is a workspace.",
      annotations: READ_ONLY,
      parameters: {
        type: "object",
        properties: { theme: specOrName.theme },
        additionalProperties: false,
      },
      async execute(_id, args: { theme?: Partial<Theme> }) {
        const tokens = tokensFor(await ctx.theme(args.theme));
        const files: Record<string, string> = {
          "tokens.json": JSON.stringify(exportDtcg(tokens), null, 2),
          "tokens.css": exportCssVariables(tokens),
        };
        if (ctx.extraFiles) Object.assign(files, await ctx.extraFiles(tokens));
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
