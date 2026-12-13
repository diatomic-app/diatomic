import { dirname } from "node:path";
import {
  addComment,
  COMPONENT_SPEC_SCHEMA,
  checkComponent,
  describeContext,
  describeScan,
  exportComponentCss,
  exportCssVariables,
  exportDtcg,
  importProject,
  instancesOf,
  loadWorkspace,
  normalizeSpec,
  renderInstance,
  saveComponent,
  saveTheme,
  scanContext,
  scanProject,
  THEME_SCHEMA,
  type Theme,
  tokensFor,
  updateComment,
} from "@diatomic-app/design";
import type { AgentTool, ToolResult } from "../types.js";
import { text } from "./paths.js";

export interface DesignToolOptions {
  /** Workspace folder (…/diatomic). Without it, only the stateless tools are offered. */
  workspace?: string;
  /** URL of a running preview, to link from results. */
  previewUrl?: () => string | undefined;
  /** The project the workspace belongs to, scanned by project_scan. Default: the workspace's parent. */
  projectRoot?: string;
  /** Called after a tool changes the workspace, e.g. to start the preview the first time. */
  onWorkspaceChange?: () => Promise<void> | void;
}

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  openWorldHint: false,
  idempotentHint: true,
};
const WRITES = {
  readOnlyHint: false,
  destructiveHint: true,
  openWorldHint: false,
  idempotentHint: true,
};

function json(value: unknown, extra = ""): ToolResult {
  return { ...text(`${JSON.stringify(value, null, 2)}${extra}`), details: value };
}

const previewLine = (options: DesignToolOptions, slug?: string) => {
  const url = options.previewUrl?.();
  return url ? `\n\nPreview: ${url}${slug ? `#${slug}` : ""}` : "";
};

/** Resolve the theme: the inline one if given, else the workspace's, else the default. */
async function themeFor(
  options: DesignToolOptions,
  inline?: Partial<Theme>,
): Promise<Partial<Theme>> {
  if (inline) return inline;
  if (options.workspace) return (await loadWorkspace(options.workspace)).theme;
  return {};
}

/** Look up a saved component by name or slug. */
async function savedSpec(options: DesignToolOptions, name: string) {
  if (!options.workspace) throw new Error("No workspace: pass the spec inline");
  const ws = await loadWorkspace(options.workspace);
  const key = name.toLowerCase();
  const found = ws.components.find(
    (c) => c.spec && (c.spec.slug === key || c.spec.name.toLowerCase() === key),
  );
  if (!found?.spec)
    throw new Error(
      `No saved component named ${name}. Saved: ${ws.components.map((c) => c.spec?.name ?? c.file).join(", ") || "none"}`,
    );
  return found.spec;
}

export function createComponentTools(options: DesignToolOptions = {}): AgentTool[] {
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
    if (args.name) return savedSpec(options, args.name);
    throw new Error("Pass spec or name");
  };

  const tools: AgentTool<never>[] = [
    {
      name: "component_render",
      label: "Render component",
      description:
        "Render a component spec in every variant and state with the theme. Returns HTML for each instance, the component's CSS, and any accessibility findings. Use it to check a design before saving it.",
      annotations: READ_ONLY,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const tokens = tokensFor(await themeFor(options, args.theme));
        const instances = instancesOf(spec, tokens).map((i) => ({
          id: i.id,
          html: renderInstance(spec, i, tokens),
        }));
        const result = {
          component: spec.slug,
          findings: checkComponent(spec, tokens),
          css: exportComponentCss(spec, tokens),
          instances,
        };
        return json(result, previewLine(options, spec.slug));
      },
    } as AgentTool<never>,
    {
      name: "component_check",
      label: "Check accessibility",
      description:
        "Check a component for accessibility problems in every variant and state: text and UI contrast, focus visibility, target size and accessible names (WCAG 2.2). Returns a list of findings, empty when it passes.",
      annotations: READ_ONLY,
      parameters: { type: "object", properties: specOrName, additionalProperties: false },
      async execute(_id, args: { spec?: unknown; name?: string; theme?: Partial<Theme> }) {
        const spec = await resolveSpec(args);
        const findings = checkComponent(spec, tokensFor(await themeFor(options, args.theme)));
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
        const tokens = tokensFor(await themeFor(options, args.theme));
        const files: Record<string, string> = {
          "tokens.json": JSON.stringify(exportDtcg(tokens), null, 2),
          "tokens.css": exportCssVariables(tokens),
        };
        if (options.workspace) {
          const ws = await loadWorkspace(options.workspace);
          files["components.css"] = ws.components
            .flatMap((c) => (c.spec ? [exportComponentCss(c.spec, tokens)] : []))
            .join("\n\n");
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
  ];

  if (options.workspace) {
    const root = options.workspace;
    const project = options.projectRoot ?? dirname(root);
    tools.push(
      {
        name: "project_scan",
        label: "Scan project",
        description:
          "Scan the project's source for its existing design system: design tokens (CSS variables, Tailwind @theme and config, SCSS variables, DTCG token files) and components (React, Vue, Svelte, Solid, Preact) with their variant props. Returns the frameworks it found, the theme it infers and the components the live preview renders from source. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const scan = await scanProject(project);
          return {
            ...text(describeScan(scan)),
            details: {
              theme: scan.theme,
              themeSources: scan.themeSources,
              components: scan.components,
            },
          };
        },
      } as AgentTool<never>,
      {
        name: "project_context",
        label: "Read project context",
        description:
          "List the project's pages (Next.js app/ and pages/ routes, or a routes/ folder) with their files, and its docs (README, docs/, design and contributing guides, MDX) with a title and the start of each. Call it before building UI in a project: read the pages closest to what you're building to reuse their components, layout and patterns, and read the docs that set rules. The live preview renders the pages too. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const context = await scanContext(project);
          return { ...text(describeContext(context)), details: context };
        },
      } as AgentTool<never>,
      {
        name: "project_import",
        label: "Import project tokens",
        description:
          "Scan the project and save its design tokens as the diatomic/ workspace theme, so components you design with component_save match the project. The project's own components aren't copied: the live preview renders them from source with the project's CSS. To change one of them, edit its source file.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const result = await importProject(project, root);
          await options.onWorkspaceChange?.();
          const lines = [
            describeScan(result.scan),
            "",
            `Saved the theme.${result.removed.length ? ` Removed stand-ins from an older import: ${result.removed.join(", ")}.` : ""}`,
          ];
          return {
            ...text(`${lines.join("\n")}${previewLine(options)}`),
            details: { theme: result.theme, removed: result.removed },
          };
        },
      } as AgentTool<never>,
    );
    tools.push(
      {
        name: "component_list",
        label: "List components",
        description:
          "List the components saved in the project's diatomic/ workspace, with the theme and any accessibility findings.",
        annotations: READ_ONLY,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const ws = await loadWorkspace(root);
          const components = ws.components.map((c) => ({
            name: c.spec?.name,
            file: `diatomic/components/${c.file}`,
            kind: c.spec?.kind,
            ...(c.error ? { error: c.error } : {}),
            problems: c.findings.filter((f) => f.severity === "error").length,
          }));
          return json({ theme: ws.theme, components }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "component_save",
        label: "Save component",
        description:
          "Save a component spec to diatomic/components/<name>.json, replacing one with the same name. The live preview updates right away. Returns the accessibility findings: fix any errors and save again.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: { spec: COMPONENT_SPEC_SCHEMA },
          required: ["spec"],
          additionalProperties: false,
        },
        async execute(_id, args: { spec: unknown }) {
          const { spec, path } = await saveComponent(root, args.spec);
          await options.onWorkspaceChange?.();
          const findings = checkComponent(spec, tokensFor((await loadWorkspace(root)).theme));
          return json(
            { saved: path, component: spec.slug, findings },
            previewLine(options, spec.slug),
          );
        },
      } as AgentTool<never>,
      {
        name: "comments_list",
        label: "List comments",
        description:
          "List the comments people pinned to component frames in the preview, with replies. Open comments only unless includeResolved is true. Act on the feedback, then reply and resolve with comment_reply.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            includeResolved: { type: "boolean", description: "Also list resolved comments" },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { includeResolved?: boolean }) {
          const ws = await loadWorkspace(root);
          const comments = ws.comments
            .filter((c) => args.includeResolved || !c.resolved)
            .map((c) => ({
              id: c.id,
              component: c.slug,
              text: c.text,
              author: c.author,
              resolved: c.resolved,
              replies: c.replies,
            }));
          return json({ comments }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "comment_reply",
        label: "Reply to comment",
        description:
          "Reply to a comment in the preview, resolve or reopen it, or start a new comment on a component (pass component instead of id). Say briefly what you changed.",
        annotations: { ...WRITES, destructiveHint: false, idempotentHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            id: { type: "string", description: "The comment to reply to" },
            component: { type: "string", description: "A component slug, to start a new comment" },
            text: { type: "string", description: "Reply or comment text" },
            resolved: { type: "boolean", description: "Resolve (true) or reopen (false)" },
          },
          additionalProperties: false,
        },
        async execute(
          _id,
          args: { id?: string; component?: string; text?: string; resolved?: boolean },
        ) {
          let comment: Awaited<ReturnType<typeof updateComment>>;
          if (args.id) {
            comment = await updateComment(root, args.id, {
              author: "Diatomic",
              ...(args.text ? { reply: args.text } : {}),
              ...(args.resolved !== undefined ? { resolved: args.resolved } : {}),
            });
          } else if (args.component) {
            comment = await addComment(root, {
              slug: args.component,
              x: 16,
              y: 16,
              text: args.text,
              author: "Diatomic",
            });
          } else {
            throw new Error("Pass id to reply to a comment, or component to start one");
          }
          await options.onWorkspaceChange?.();
          return json({ comment }, previewLine(options, comment.slug));
        },
      } as AgentTool<never>,
      {
        name: "theme_set",
        label: "Set theme",
        description:
          "Change the workspace theme: brand seed color, spacing unit, type size and ratio, radius, font. Every component re-renders from it. Only the fields you pass change.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: THEME_SCHEMA,
        async execute(_id, args: Partial<Theme>) {
          const theme = await saveTheme(root, args);
          await options.onWorkspaceChange?.();
          return json({ theme }, previewLine(options));
        },
      } as AgentTool<never>,
    );
  }
  return tools as unknown as AgentTool[];
}
