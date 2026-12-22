import { mkdir, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  addComment,
  BRAND_CATEGORIES,
  BRAND_SOURCES,
  COMPONENT_SPEC_SCHEMA,
  checkBrandCompliance,
  checkComponent,
  describeContext,
  describeDataNeeds,
  describeScan,
  importProject,
  inferBrand,
  inferDataNeeds,
  loadBrand,
  loadRules,
  loadWorkspace,
  saveBrand,
  saveComponent,
  saveExamples,
  saveTheme,
  scanContext,
  scanProject,
  studyBrandSource,
  THEME_SCHEMA,
  type Theme,
  type Thresholds,
  tokensFor,
  updateComment,
  WCAG_AA,
} from "@diatomic-app/design";
import type { AgentTool, ToolResult } from "../types.js";
import { text } from "./paths.js";
import { createSpecTools } from "./spec-tools.js";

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

function slugify(file: string, component?: string): string {
  const base = file.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const extra = component ? `--${component.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : "";
  return (base + extra).replace(/(^-+|-+$)/g, "");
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
  return { ...text(`${JSON.stringify(value)}${extra}`), details: value };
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

/** The workspace's rule-set thresholds (diatomic/rules/), or WCAG AA without a workspace. */
async function rulesFor(options: DesignToolOptions): Promise<Thresholds> {
  return options.workspace ? (await loadRules(options.workspace)).thresholds : WCAG_AA;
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

/** Write exported files under diatomic/export/. Returns their paths, relative to the project. */
async function saveExport(root: string, project: string, files: Record<string, string>) {
  const saved: string[] = [];
  for (const [file, body] of Object.entries(files)) {
    const path = join(root, "export", file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, `${body.trimEnd()}\n`);
    saved.push(relative(project, path));
  }
  return saved;
}

export function createComponentTools(options: DesignToolOptions = {}): AgentTool[] {
  const tools: AgentTool<never>[] = createSpecTools({
    theme: (inline) => themeFor(options, inline),
    rules: () => rulesFor(options),
    savedSpec: (name) => savedSpec(options, name),
    previewLine: (slug) => previewLine(options, slug),
    ...(options.workspace
      ? {
          savedSpecs: async () =>
            (await loadWorkspace(options.workspace as string)).components.flatMap((c) =>
              c.spec ? [c.spec] : [],
            ),
          saveExport: (files) =>
            saveExport(
              options.workspace as string,
              options.projectRoot ?? dirname(options.workspace as string),
              files,
            ),
        }
      : {}),
  }) as AgentTool<never>[];

  if (options.workspace) {
    const root = options.workspace;
    const project = options.projectRoot ?? dirname(root);
    tools.push(
      {
        name: "project_scan",
        label: "Scan project",
        description:
          "Scan the project's source for its existing design system: design tokens (CSS variables, Tailwind @theme and config, SCSS variables, DTCG token files) and components (React, Vue, Svelte, Solid, Preact) with their variant props. Returns the frameworks it found, the theme it infers and the components the live preview renders from source. Lists up to 60 components: pass search for one you know the name of, or for the rest. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            search: {
              type: "string",
              description: "Only components whose name or file contains this",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { search?: string }) {
          const scan = await scanProject(project);
          const wanted = args.search?.trim().toLowerCase();
          if (wanted)
            scan.components = scan.components.filter((c) =>
              `${c.name} ${c.file}`.toLowerCase().includes(wanted),
            );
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
            // project_scan lists the components: this is about the theme.
            describeScan(result.scan, { components: false }),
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
          return json(
            {
              theme: ws.theme,
              ruleSets: ws.rules.sets.map((r) => r.name),
              thresholds: ws.rules.thresholds,
              components,
            },
            previewLine(options),
          );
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
          const ws = await loadWorkspace(root);
          const tokens = tokensFor(ws.theme);
          const findings = [
            ...checkComponent(spec, tokens, ws.rules.thresholds),
            ...checkBrandCompliance(spec, tokens, ws.brand),
          ];
          return json(
            { saved: path, component: spec.slug, findings },
            previewLine(options, spec.slug),
          );
        },
      } as AgentTool<never>,
      {
        name: "component_data",
        label: "Work out a component's data",
        description:
          "Before saving examples for a component or page, find the data it needs from the app's source: its props and their types, the route params and query values it reads, where it loads data from (fetch, query hooks, loaders, stores, data files, with a sample of each data file), and the props the app passes where it renders it. Returns a draft example to refine with real values and save with component_examples_save. Use it for every page and every component that shows app data, instead of guessing props. Reads files only; changes nothing.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Component or page file, relative to the project root (e.g. src/components/Gallery.tsx).",
            },
            component: {
              type: "string",
              description: "Named export, if the component isn't the file's default export.",
            },
          },
          required: ["file"],
          additionalProperties: false,
        },
        async execute(_id, args: { file: string; component?: string }) {
          const needs = await inferDataNeeds(project, args.file, {
            ...(args.component ? { component: args.component } : {}),
            workspace: root,
          });
          return { ...text(describeDataNeeds(needs)), details: needs };
        },
      } as AgentTool<never>,
      {
        name: "component_examples_save",
        label: "Save component examples",
        description:
          "Save mock props, children, and route for a component so the live preview can render it with real-looking data. Call component_data first to get the props, route and data shape from the app's source. Pass the component file (e.g. src/components/Card.vue), an optional named export, and a list of examples. Each example needs a name and optionally props (object), children (string), and route (path, params, query) for pages. An empty list removes saved examples. Saved to diatomic/examples/<component>.json and updates the preview.",
        annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Component file, relative to the project root (e.g. src/components/Card.vue).",
            },
            component: {
              type: "string",
              description: "Named export, if the component isn't the file's default export.",
            },
            examples: {
              type: "array",
              description:
                "Mock examples. Each needs a name and optionally props (object), children (string), and route (path, params, query) for pages.",
            },
          },
          required: ["file", "examples"],
          additionalProperties: false,
        },
        async execute(_id, args: { file: string; component?: string; examples: unknown[] }) {
          const { set, path, removed } = await saveExamples(root, {
            file: args.file,
            component: args.component,
            examples: args.examples,
          });
          await options.onWorkspaceChange?.();
          return json(
            { saved: path, removed, component: set.file, examples: set.examples.length },
            previewLine(options, slugify(set.file, set.component)),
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
              ...(c.target ? { on: c.target } : {}),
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
      {
        name: "brand_get",
        label: "Read brand guidelines",
        description:
          "Read the project's saved brand guidelines from diatomic/brand.json (and diatomic/brand.md). Call this before designing new components or pages so your work follows the brand's colours, typography, spacing, radius, motion, voice and accessibility rules.",
        annotations: READ_ONLY,
        parameters: { type: "object", properties: {}, additionalProperties: false },
        async execute() {
          const brand = await loadBrand(root);
          if (!brand) {
            return json(
              {
                brand: null,
                hint: "No brand guidelines saved yet. Call brand_study (with an existing PDF, Markdown, HTML or URL) or brand_infer (from the project's current designs), then save with brand_write.",
              },
              previewLine(options),
            );
          }
          return json({ brand }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_study",
        label: "Study brand guidelines",
        description:
          "Read and interpret an existing brand guideline document (local PDF, Markdown, HTML, text file, public URL, or pasted text). Extracts structured rules (colour, typography, radius, spacing, voice, logo) with citations, suggests theme tokens, identifies thin/missing areas, and labels gap-filling recommendations. Refine the result and save it with brand_write.",
        annotations: { ...READ_ONLY, openWorldHint: true },
        parameters: {
          type: "object",
          properties: {
            file: {
              type: "string",
              description:
                "Path to a guideline file (PDF, Markdown, HTML, text), relative to the project root or absolute.",
            },
            url: {
              type: "string",
              description: "Public HTTP/HTTPS URL of a brand guidelines page.",
            },
            text: {
              type: "string",
              description: "Raw text or Markdown of a brand guideline document.",
            },
            name: {
              type: "string",
              description: "Optional brand or project name.",
            },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { file?: string; url?: string; text?: string; name?: string }) {
          const file = args.file
            ? isAbsolute(args.file)
              ? args.file
              : join(project, args.file)
            : undefined;
          const result = await studyBrandSource({
            ...(file ? { file } : {}),
            ...(args.url ? { url: args.url } : {}),
            ...(args.text ? { text: args.text } : {}),
            ...(args.name ? { name: args.name } : {}),
          });
          return json(result, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_infer",
        label: "Infer brand guidelines",
        description:
          "Infer plain-language brand guidelines from the project's existing tokens, components, and theme. Every rule includes the intent behind it, a live Do/Don't example, and its source (inferred vs recommended). Review or refine, then save with brand_write.",
        annotations: READ_ONLY,
        parameters: {
          type: "object",
          properties: {
            name: { type: "string", description: "Optional brand or project name." },
          },
          additionalProperties: false,
        },
        async execute(_id, args: { name?: string }) {
          const ws = await loadWorkspace(root);
          const guidelines = await inferBrand(project, {
            theme: ws.theme,
            ...(args.name ? { name: args.name } : {}),
          });
          return json({ guidelines }, previewLine(options));
        },
      } as AgentTool<never>,
      {
        name: "brand_write",
        label: "Save brand guidelines",
        description:
          "Save structured brand guidelines to diatomic/brand.json and diatomic/brand.md, and optionally update diatomic/theme.json to match. Updates the Brand page in the live preview.",
        annotations: WRITES,
        executionMode: "sequential",
        parameters: {
          type: "object",
          properties: {
            guidelines: {
              type: "object",
              description: `BrandGuidelines object with name, summary, sources, and rules (categories: ${BRAND_CATEGORIES.join(", ")}; sources: ${BRAND_SOURCES.join(", ")}).`,
            },
            theme: {
              ...THEME_SCHEMA,
              description: "Optional theme updates to apply alongside the brand guidelines.",
            },
          },
          required: ["guidelines"],
          additionalProperties: false,
        },
        async execute(_id, args: { guidelines: unknown; theme?: Partial<Theme> }) {
          const saved = await saveBrand(root, args.guidelines);
          const theme = args.theme ? await saveTheme(root, args.theme) : undefined;
          await options.onWorkspaceChange?.();
          return json(
            {
              saved: { json: saved.jsonPath, markdown: saved.mdPath },
              rules: saved.brand.rules.length,
              ...(theme ? { theme } : {}),
            },
            previewLine(options),
          );
        },
      } as AgentTool<never>,
    );
  }
  return tools as unknown as AgentTool[];
}
