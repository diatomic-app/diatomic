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
import { validateArguments } from "../validate.js";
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
  /**
   * Write exported files to the workspace (or an explicit project directory `outDir`) and return
   * where they are, so the model doesn't have to read them and type them out again. Without it,
   * design_export only returns them.
   */
  saveExport?: (files: Record<string, string>, outDir?: string) => Promise<string[]>;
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
  return { ...text(`${JSON.stringify(value)}${extra}`), details: value };
}

/** The view that shows component_render's result in Claude and ChatGPT, served by the MCP server. */
export const COMPONENT_VIEW_URI = "ui://diatomic/component.html";

/** component_render, component_check and design_export. */
export function createSpecTools(ctx: SpecToolContext = STATELESS): AgentTool[] {
  // The full schemas are long, and every request to a model carries every tool's. With a
  // workspace, component_save and theme_set have them, so these tools only point there.
  const brief = ctx.savedSpec !== undefined;
  const specOrName = {
    spec: brief
      ? { type: "object" as const, description: "An unsaved spec, as component_save takes it" }
      : { ...COMPONENT_SPEC_SCHEMA, description: "The component spec, inline" },
    name: {
      type: "string" as const,
      description: "Name of a saved component, instead of an inline spec",
    },
    theme: brief
      ? { type: "object" as const, description: "Theme to try, as theme_set takes it" }
      : { ...THEME_SCHEMA, description: "Theme to use instead of the workspace theme" },
  };
  const themeOf = (theme?: Partial<Theme>) => {
    if (theme && brief) validateArguments(THEME_SCHEMA, theme, "theme");
    return ctx.theme(theme);
  };
  const resolveSpec = async (args: { spec?: unknown; name?: string }) => {
    if (args.spec) {
      if (brief) validateArguments(COMPONENT_SPEC_SCHEMA, args.spec, "spec");
      return normalizeSpec(args.spec);
    }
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
        "Render a component spec in every variant and state with the theme. Returns any accessibility findings and the HTML of one size at rest; design_export gives the CSS. Clients that support MCP Apps also show it to the user as a visual preview. Use it to check a design before saving it: component_save returns the same findings.",
      annotations: READ_ONLY,
      uiResource: COMPONENT_VIEW_URI,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const tokens = tokensFor(await themeOf(args.theme));
        const instances = instancesOf(spec, tokens).map((i) => ({
          id: i.id,
          html: renderInstance(spec, i, tokens),
        }));
        const summary = {
          component: spec.slug,
          title: spec.name,
          kind: spec.kind,
          surface: tokens.color.surface,
          findings: checkComponent(spec, tokens, await ctx.rules()),
        };
        // What the model reads. A button has 60 instances and 10 kB of CSS, so it gets the HTML of
        // one size in its first state: the rest differ only as the CSS says. The view gets it all.
        const size = spec.variants.size.includes("md") ? "md" : spec.variants.size[0];
        const shown = instances.filter((i) => i.id.endsWith(`/${size}/${spec.states[0]}`));
        const forModel = {
          ...summary,
          instances: shown,
          rendered: { ...spec.variants, states: spec.states, total: instances.length },
        };
        return {
          ...json(forModel, ctx.previewLine?.(spec.slug)),
          viewData: { ...summary, css: exportComponentCss(spec, tokens), instances },
        };
      },
    } as AgentTool<never>,
    {
      name: "component_check",
      label: "Check accessibility",
      description:
        "Check a component spec for accessibility problems in every variant and state: text and UI contrast, focus visibility, target size and accessible names (WCAG 2.2 AA, or stricter where the team's rule sets in diatomic/rules/ say so). For specs only: component_show reports on the project's own source components. Returns a list of findings, empty when it passes.",
      annotations: READ_ONLY,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const findings = checkComponent(
          spec,
          tokensFor(await themeOf(args.theme)),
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
      description: `Export the design tokens as DTCG JSON (tokens.json) and CSS custom properties (tokens.css). Pass spec or name to export that component too, or neither to export every saved component when there is a workspace: their CSS (components.css), or with react: true a typed React component and stylesheet each (react/<name>.tsx and .css). ${
        ctx.saveExport
          ? "To put them in the project, pass save: true: it writes them to diatomic/export/ and returns only their paths, to move with a shell command instead of typing them out."
          : "Write the files into the project as they are."
      }`,
      annotations: ctx.saveExport ? { ...READ_ONLY, readOnlyHint: false } : READ_ONLY,
      parameters: {
        type: "object",
        properties: {
          ...specOrName,
          react: {
            type: "boolean",
            description: "Export the components as React (TSX) with their stylesheets",
          },
          ...(ctx.saveExport
            ? {
                save: {
                  type: "boolean" as const,
                  description: "Write the files to diatomic/export/ and return their paths",
                },
                outDir: {
                  type: "string" as const,
                  description:
                    "Write exported files directly into this project directory (e.g. 'src/components') to build a prototyped component into the project",
                },
              }
            : {}),
        },
        additionalProperties: false,
      },
      async execute(
        _id,
        args: {
          spec?: unknown;
          name?: string;
          theme?: Partial<Theme>;
          react?: boolean;
          save?: boolean;
          outDir?: string;
        },
      ) {
        const tokens = tokensFor(await themeOf(args.theme));
        const specs = args.spec || args.name ? [await resolveSpec(args)] : await ctx.savedSpecs?.();
        if (args.react && !specs?.length)
          throw new Error("No component to export: pass spec, or save one first");
        const directToProject = Boolean(args.outDir && ctx.saveExport);
        const files: Record<string, string> = directToProject
          ? { "tokens.css": exportCssVariables(tokens) }
          : {
              "tokens.json": JSON.stringify(exportDtcg(tokens), null, 2),
              "tokens.css": exportCssVariables(tokens),
            };
        if (specs && args.react)
          for (const spec of specs)
            for (const [file, body] of Object.entries(exportReact(spec, tokens)))
              files[directToProject ? file : `react/${file}`] = body;
        else if (specs)
          files["components.css"] = specs.map((s) => exportComponentCss(s, tokens)).join("\n\n");
        if ((args.save || args.outDir) && ctx.saveExport) {
          const saved = await ctx.saveExport(files, args.outDir);
          return { ...text(`Wrote:\n${saved.join("\n")}`), details: { saved } };
        }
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
