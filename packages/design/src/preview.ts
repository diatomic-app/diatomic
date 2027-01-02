/**
 * `diatomic preview`: a local web server that shows the workspace gallery and reloads it in the
 * browser whenever a file in the workspace changes, whether a person or the agent changed it.
 */

import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { inferBrand, renderBrandMarkdown, saveBrand, studyBrandSource } from "./brand.js";
import { EXAMPLES_DIR, loadExamples } from "./examples.js";
import { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
import { type RecentEdit, renderGallery } from "./gallery.js";
import type { LiveBuild } from "./live/build.js";
import { type LiveProject, liveProject } from "./live/project.js";
import { slugify } from "./spec.js";
import type { Theme } from "./theme.js";
import {
  addComment,
  addDrawing,
  addSelection,
  type CanvasDrawing,
  type CanvasStroke,
  clearDrawings,
  clearSelections,
  flagPrototype,
  formatDrawingsContext,
  formatSelectionsContext,
  loadDrawings,
  loadPrototypes,
  loadSelections,
  loadWorkspace,
  removeDrawing,
  removeSelection,
  type SelectedElement,
  saveComponent,
  saveLayout,
  saveTheme,
  unflagPrototype,
  updateComment,
} from "./workspace.js";

export interface AgentPrompt {
  prompt: string;
  slug?: string;
  name?: string;
  file?: string;
  selections?: SelectedElement[];
  /** What the person typed, without the context the preview adds for the agent. */
  shown?: string;
  /** Start a new conversation with this prompt, such as one for a comment. */
  fresh?: boolean;
}

/** Auto: the agent makes changes itself. Ask: the person says yes to each change first. */
export type AgentMode = "auto" | "ask";

export interface AgentStatus {
  connected: boolean;
  busy?: boolean;
  label?: string;
  /** The agent that's active, when there's a choice of them. */
  agent?: string;
  /** What happens to a prompt sent while the agent works. Default: steer. */
  whileBusy?: "steer" | "queue";
  /** The turn in progress can be stopped from the preview. */
  canStop?: boolean;
  /** Whether the agent changes files itself or asks first. Absent: there's no such choice. */
  mode?: AgentMode;
  /** The agent is waiting for the person to answer a question. */
  waiting?: boolean;
  /** Where the built-in Diatomic provider gets credentials from, if configured. */
  authSource?: "env" | "saved" | "ant" | "none";
  /** True when the preview supports opening the agent menu to log in or configure an agent. */
  canConfigure?: boolean;
}

/** One API-key provider offered in the preview's setup/login UI. */
export interface AgentAuthProvider {
  id: string;
  label: string;
  keyUrl?: string;
  baseUrl: string;
  defaultModel: string;
  requiresKey: boolean;
  configured: boolean;
  source?: "env" | "saved" | "ant";
}

/** Current API credential state shown in the preview (never includes raw API keys). */
export interface AgentAuthState {
  provider?: string;
  source: "env" | "saved" | "ant" | "none";
  model?: string;
  baseUrl?: string;
  providers: AgentAuthProvider[];
}

/** Input submitted from the preview's setup/login form. */
export interface AgentLoginInput {
  provider: string;
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

/** A named choice in the preview's agent menu. */
export interface AgentChoice {
  id: string;
  name: string;
}

/** What the preview's agent menu offers, and what's chosen. */
export interface AgentChoices {
  agents: Array<AgentChoice & { version?: string }>;
  /** The agent prompts go to. */
  active?: string;
  /** The agent the models and effort levels below belong to. */
  shown?: string;
  /** The chosen model and effort. Absent: the agent's own default. */
  model?: string;
  effort?: string;
  models: Array<AgentChoice & { efforts?: AgentChoice[] }>;
  efforts: AgentChoice[];
  /** A model id that isn't listed can be typed in. */
  customModel: boolean;
  /** Why the agent couldn't say what it offers, such as not being signed in. */
  error?: string;
  /** API provider login/setup state for the built-in Diatomic agent. */
  auth?: AgentAuthState;
}

/** A choice made in the agent menu. An empty model or effort goes back to the default. */
export interface AgentSelection {
  agent: string;
  model?: string;
  effort?: string;
}

/** The agents the preview's chat can switch between. */
export interface AgentPicker {
  describe(agent?: string): Promise<AgentChoices>;
  select(selection: AgentSelection): Promise<AgentChoices>;
  setMode?(mode: AgentMode): Promise<void>;
  /** Answer an "ask" message. "all" also says yes to the turn's other edits. */
  answer?(id: string, reply: "yes" | "all" | "no"): void;
  /** Fetch available models for a provider and API key in the setup wizard. */
  fetchModels?(input: AgentLoginInput): Promise<{ models: AgentChoice[]; error?: string }>;
  /** Save credentials for the built-in Diatomic agent from the preview UI. */
  login?(input: AgentLoginInput): Promise<AgentChoices>;
  /** Remove saved credentials for one provider (or all when omitted). */
  logout?(provider?: string): Promise<AgentChoices>;
}

export interface AgentChatMessage {
  id: string;
  /**
   * "note" is a line about the conversation; "changes" lists the files a turn changed; "ask" is
   * something the agent wants to do, with the file, command or tool as its text.
   */
  role: "user" | "assistant" | "tool" | "note" | "changes" | "ask";
  text: string;
  status?: "streaming" | "done" | "error";
  tool?: string;
  /** changes: the files, relative to the project. */
  files?: string[];
  /** changes: whether they can be put back, or have been. */
  undo?: "ready" | "done";
  /** ask: what kind of thing it is. "edit" changes the design or a file in the project. */
  ask?: "edit" | "command" | "tool";
  /** ask: the lines that would change, each starting with "+", "-" or a space. */
  diff?: string;
  /** ask: what the person said. */
  answer?: "waiting" | "yes" | "no";
  /** note: a new conversation starts here, and what's above it is an earlier one. */
  fresh?: boolean;
  createdAt: string;
}

export interface PreviewOptions {
  /** The workspace folder (…/diatomic). */
  root: string;
  port?: number;
  host?: string;
  /** Try the next ports when the port is taken. Default: 10. */
  portAttempts?: number;
  /**
   * The project whose own components to render live from source. Default:
   * the workspace's parent folder. Pass false to show only the workspace's specs.
   */
  project?: string | false;
  /** Called when the user submits a prompt from the preview UI's ask box. */
  onPrompt?: (input: AgentPrompt) => void | Promise<void>;
  /** Initial or current agent connection state; defaults to `{ connected: Boolean(onPrompt) }`. */
  agentStatus?: () => AgentStatus;
  /** Lets the person choose the agent, model and effort in the preview. */
  agents?: AgentPicker;
  /** Called when the person stops the turn in progress. */
  onStop?: () => void;
  /** Called to put back the files a turn changed, with the id of its "changes" message. */
  onUndo?: (id: string) => Promise<{ restored: string[]; skipped: string[] }>;
}

export interface PreviewServer {
  url: string;
  /**
   * Tell open pages what the agent is doing, so the frames it's changing light up: call with
   * done false when a tool starts and true when it ends.
   */
  agentActivity(activity: { tool: string; args: unknown; done: boolean }): void;
  /** Push updated agent connection/busy status to open preview pages. */
  setAgentStatus(status: AgentStatus): void;
  /** Upsert a chat transcript entry and broadcast it to open preview pages. */
  pushChat(message: AgentChatMessage): void;
  /** Clear the chat transcript shown in open preview pages. */
  clearChat(): void;
  /** Open and focus one or more component frames in open preview pages. */
  focus(target: { slug?: string; file?: string; component?: string }): Promise<string[]>;
  close(): Promise<void>;
}

const MAX_CHAT_HISTORY = 100;

export async function startPreview(options: PreviewOptions): Promise<PreviewServer> {
  const host = options.host ?? "127.0.0.1";
  await mkdir(options.root, { recursive: true });
  const clients = new Set<ServerResponse>();
  let status: AgentStatus = options.agentStatus?.() ?? { connected: Boolean(options.onPrompt) };
  let chatHistory: AgentChatMessage[] = [];
  const recentEdits = new Map<string, { at: number; by: "agent" | "file" }>();
  const recordRecent = (slugs: readonly string[], by: "agent" | "file") => {
    const now = Date.now();
    for (const slug of slugs) {
      if (!slug) continue;
      const prev = recentEdits.get(slug);
      // Keep "agent" attribution when the file watcher fires right after an agent tool write.
      const nextBy = prev && prev.by === "agent" && now - prev.at < 10_000 ? "agent" : by;
      recentEdits.set(slug, { at: now, by: nextBy });
    }
  };
  const orderedRecentEdits = (): RecentEdit[] =>
    [...recentEdits.entries()]
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, 5)
      .map(([slug, info]) => ({ slug, by: info.by }));
  const currentStatus = (): AgentStatus => options.agentStatus?.() ?? status;
  const notify = () => {
    for (const client of clients) client.write("data: changed\n\n");
  };
  const emit = (event: string, data: unknown) => {
    const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) client.write(line);
  };
  /** The frames a set of changed files belongs to: spec files by name, sources by build. */
  const slugsFor = async (files: string[]): Promise<string[]> => {
    const build = live ? await live.current() : undefined;
    const out = new Set<string>();
    for (const f of files) {
      const spec = /(?:^|\/)components\/([a-z0-9-]+)\.json$/.exec(f);
      if (spec) out.add(spec[1] as string);
      for (const c of build?.components ?? []) if (c.file === f || c.stories === f) out.add(c.slug);
    }
    return [...out];
  };
  const projectRoot = options.project === undefined ? dirname(options.root) : options.project;
  const projectPath = projectRoot || dirname(options.root);
  let knownSlugs: Set<string> | undefined;
  const recentAgentFiles = new Map<string, number>();
  let exampleRebuildTimer: NodeJS.Timeout | undefined;
  let exampleRebuildInFlight: Promise<unknown> | undefined;
  let exampleRebuildPending = false;
  const runExampleRebuild = () => {
    if (!live) return;
    exampleRebuildPending = false;
    // liveProject's onBuild callback already notifies clients once the index finishes rebuilding.
    exampleRebuildInFlight = live
      .rebuild()
      .then(() => {
        emit("changed", { slugs: [] });
      })
      .catch(() => {})
      .finally(() => {
        exampleRebuildInFlight = undefined;
        if (exampleRebuildPending) {
          exampleRebuildTimer = setTimeout(runExampleRebuild, 80);
        }
      });
  };
  const rebuildForExamples = () => {
    clearTimeout(exampleRebuildTimer);
    if (!live) {
      emit("changed", { slugs: [] });
      notify();
      return;
    }
    if (exampleRebuildInFlight) {
      exampleRebuildPending = true;
      return;
    }
    exampleRebuildTimer = setTimeout(runExampleRebuild, 80);
  };
  const live: LiveProject | undefined = projectRoot
    ? liveProject(projectRoot, {
        host: host === "0.0.0.0" ? "127.0.0.1" : host,
        examples: () => loadExamples(options.root),
        taken: async () =>
          new Set(
            (await loadWorkspace(options.root)).components.flatMap((c) =>
              c.spec ? [c.spec.slug] : [],
            ),
          ),
        onBuild: (build, changed) => {
          const prev = knownSlugs;
          knownSlugs = new Set(build.components.map((c) => c.slug));
          const now = Date.now();
          for (const [f, at] of recentAgentFiles) {
            if (now - at > 10_000) recentAgentFiles.delete(f);
          }
          void Promise.all([
            slugsFor(changed),
            live?.dependents(changed).catch(() => []) ?? [],
          ]).then(([slugs, using]) => {
            if (slugs.length) recordRecent(slugs, "file");
            notify();
            // The frames that only use a changed file (a stylesheet, a child) say they changed
            // too, but don't open for it.
            const also = using.filter((s) => !slugs.includes(s));
            if (slugs.length || also.length) emit("changed", { slugs, also });
            if (prev) {
              const agentTouched = changed.some((f) => recentAgentFiles.has(f));
              const added = slugs.filter((s) => !prev.has(s));
              if (agentTouched && added.length) emit("open", { slugs: added });
            }
          });
        },
      })
    : undefined;
  void live?.current();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "POST") {
        // Only the preview page itself may write: same origin and a JSON body, which a form on
        // another site can't send without a CORS preflight this server never answers.
        if (
          !sameOrigin(req, host) ||
          !/^application\/json\b/.test(req.headers["content-type"] ?? "")
        ) {
          return send(res, 403, "text/plain", "Forbidden");
        }
        const body = await readJson(req);
        if (url.pathname === "/api/layout") {
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(await saveLayout(options.root, body)),
          );
        }
        if (url.pathname === "/api/component") {
          const { spec } = await saveComponent(options.root, (body as { spec?: unknown }).spec);
          return send(res, 200, "application/json", JSON.stringify(spec));
        }
        if (url.pathname === "/api/theme") {
          const theme = await saveTheme(options.root, body as Partial<Theme>);
          return send(res, 200, "application/json", JSON.stringify(theme));
        }
        if (url.pathname === "/api/brand") {
          const { brand } = await saveBrand(options.root, body);
          return send(res, 200, "application/json", JSON.stringify({ brand }));
        }
        if (url.pathname === "/api/brand/infer") {
          const ws = await loadWorkspace(options.root);
          const info = await projectMeta(projectRoot || dirname(options.root));
          const guidelines = await inferBrand(projectRoot || dirname(options.root), {
            theme: ws.theme,
            ...(info.name ? { name: info.name } : {}),
          });
          const { brand } = await saveBrand(options.root, guidelines);
          return send(res, 200, "application/json", JSON.stringify({ brand }));
        }
        if (url.pathname === "/api/brand/study") {
          const b = (body ?? {}) as { text?: unknown; url?: unknown; name?: unknown };
          const studied = await studyBrandSource({
            ...(typeof b.text === "string" && b.text.trim() ? { text: b.text } : {}),
            ...(typeof b.url === "string" && b.url.trim() ? { url: b.url } : {}),
            ...(typeof b.name === "string" && b.name.trim() ? { name: b.name } : {}),
          });
          const { brand } = await saveBrand(options.root, studied.guidelines);
          if (Object.keys(studied.suggestedTheme).length) {
            await saveTheme(options.root, studied.suggestedTheme);
          }
          return send(
            res,
            200,
            "application/json",
            JSON.stringify({ brand, suggestedTheme: studied.suggestedTheme, gaps: studied.gaps }),
          );
        }
        if (url.pathname === "/api/comments") {
          const b = (body ?? {}) as Record<string, unknown>;
          const comment = await addComment(options.root, {
            slug: b.slug,
            x: b.x,
            y: b.y,
            target: b.target,
            text: b.text,
          });
          return send(res, 200, "application/json", JSON.stringify(comment));
        }
        const match = /^\/api\/comments\/([\w-]+)$/.exec(url.pathname);
        if (match) {
          const b = body as { reply?: unknown; resolved?: unknown };
          const comment = await updateComment(options.root, match[1] as string, {
            ...(b.reply !== undefined ? { reply: b.reply } : {}),
            ...(b.resolved !== undefined ? { resolved: b.resolved } : {}),
          });
          return send(res, 200, "application/json", JSON.stringify(comment));
        }
        if (url.pathname === "/api/prototypes") {
          const b = (body ?? {}) as {
            action?: unknown;
            slug?: unknown;
            file?: unknown;
            name?: unknown;
            note?: unknown;
          };
          const slug = typeof b.slug === "string" ? b.slug.trim() : "";
          if (!slug) throw new BadRequest("Prototype slug is required");
          const next =
            b.action === "unflag"
              ? (await unflagPrototype(options.root, slug)).prototypes
              : await flagPrototype(options.root, {
                  slug,
                  ...(typeof b.file === "string" && b.file.trim() ? { file: b.file.trim() } : {}),
                  ...(typeof b.name === "string" && b.name.trim() ? { name: b.name.trim() } : {}),
                  ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}),
                });
          notify();
          return send(res, 200, "application/json", JSON.stringify(next));
        }
        if (url.pathname === "/api/selections") {
          const b = (body ?? {}) as {
            action?: unknown;
            id?: unknown;
            element?: Record<string, unknown>;
          };
          let next: SelectedElement[];
          if (b.action === "clear") {
            next = await clearSelections(options.root);
          } else if (b.action === "remove" && typeof b.id === "string") {
            next = await removeSelection(options.root, b.id);
          } else {
            const el = (b.element ?? b) as Record<string, unknown>;
            next = await addSelection(options.root, {
              slug: typeof el.slug === "string" ? el.slug : "",
              ...(typeof el.frameName === "string" ? { frameName: el.frameName } : {}),
              ...(typeof el.frameFile === "string" ? { frameFile: el.frameFile } : {}),
              tag: typeof el.tag === "string" ? el.tag : "",
              ...(typeof el.component === "string" ? { component: el.component } : {}),
              ...(typeof el.label === "string" ? { label: el.label } : {}),
              selector: typeof el.selector === "string" ? el.selector : "",
              ...(typeof el.variant === "string" ? { variant: el.variant } : {}),
              ...(typeof el.html === "string" ? { html: el.html } : {}),
              ...(el.styles && typeof el.styles === "object"
                ? { styles: el.styles as Record<string, string> }
                : {}),
              ...(el.rect && typeof el.rect === "object"
                ? { rect: el.rect as NonNullable<SelectedElement["rect"]> }
                : {}),
              ...(el.source && typeof el.source === "object"
                ? { source: el.source as NonNullable<SelectedElement["source"]> }
                : {}),
              ...(typeof el.note === "string" ? { note: el.note } : {}),
            });
          }
          emit("selections", next);
          return send(res, 200, "application/json", JSON.stringify(next));
        }
        if (url.pathname === "/api/drawings") {
          const b = (body ?? {}) as {
            action?: unknown;
            id?: unknown;
            slug?: unknown;
            drawing?: Record<string, unknown>;
          };
          let next: CanvasDrawing[];
          if (b.action === "clear") {
            next = await clearDrawings(
              options.root,
              typeof b.slug === "string" ? b.slug : undefined,
            );
          } else if (b.action === "remove" && typeof b.id === "string") {
            next = await removeDrawing(options.root, b.id);
          } else {
            const d = (b.drawing ?? b) as Record<string, unknown>;
            next = await addDrawing(options.root, {
              slug: typeof d.slug === "string" ? d.slug : "",
              ...(typeof d.frameName === "string" ? { frameName: d.frameName } : {}),
              ...(typeof d.frameFile === "string" ? { frameFile: d.frameFile } : {}),
              width: typeof d.width === "number" ? d.width : 0,
              height: typeof d.height === "number" ? d.height : 0,
              strokes: Array.isArray(d.strokes) ? (d.strokes as CanvasStroke[]) : [],
              ...(typeof d.note === "string" ? { note: d.note } : {}),
            });
          }
          emit("drawings", next);
          return send(res, 200, "application/json", JSON.stringify(next));
        }
        if (url.pathname === "/api/prompt") {
          const b = (body ?? {}) as {
            prompt?: unknown;
            slug?: unknown;
            name?: unknown;
            file?: unknown;
            selections?: unknown;
            shown?: unknown;
            fresh?: unknown;
          };
          const rawPrompt = typeof b.prompt === "string" ? b.prompt.trim() : "";
          if (!rawPrompt) throw new BadRequest("Prompt must be a non-empty string");
          if (!options.onPrompt) {
            return send(
              res,
              503,
              "application/json",
              JSON.stringify({ error: "No agent is connected" }),
            );
          }
          const selections = Array.isArray(b.selections)
            ? (b.selections as SelectedElement[])
            : await loadSelections(options.root);
          const drawings = await loadDrawings(options.root);
          const selectionCtx = formatSelectionsContext(selections);
          const drawingCtx = formatDrawingsContext(drawings);
          const extraCtx = [selectionCtx, drawingCtx].filter(Boolean).join("\n\n");
          const prompt = extraCtx ? `${rawPrompt}\n\n${extraCtx}` : rawPrompt;
          const input: AgentPrompt = {
            prompt,
            ...(typeof b.slug === "string" && b.slug ? { slug: b.slug } : {}),
            ...(typeof b.name === "string" && b.name ? { name: b.name } : {}),
            ...(typeof b.file === "string" && b.file ? { file: b.file } : {}),
            ...(selections.length ? { selections } : {}),
            ...(typeof b.shown === "string" && b.shown.trim() ? { shown: b.shown.trim() } : {}),
            ...(b.fresh === true ? { fresh: true } : {}),
          };
          const wasBusy = Boolean(currentStatus().busy);
          Promise.resolve()
            .then(() => options.onPrompt?.(input))
            .catch(() => {});
          return send(res, 202, "application/json", JSON.stringify({ ok: true, queued: wasBusy }));
        }
        if (url.pathname === "/api/agents" && options.agents) {
          const b = (body ?? {}) as Record<string, unknown>;
          if (typeof b.agent !== "string") throw new BadRequest("Name an agent");
          const chosen = await options.agents.select({
            agent: b.agent,
            ...(typeof b.model === "string" ? { model: b.model.trim() } : {}),
            ...(typeof b.effort === "string" ? { effort: b.effort } : {}),
          });
          return send(res, 200, "application/json", JSON.stringify(chosen));
        }
        if (url.pathname === "/api/agents/mode" && options.agents?.setMode) {
          const mode = (body as { mode?: unknown } | undefined)?.mode;
          if (mode !== "auto" && mode !== "ask") throw new BadRequest("The mode is auto or ask");
          await options.agents.setMode(mode);
          return send(res, 200, "application/json", JSON.stringify({ mode }));
        }
        if (url.pathname === "/api/agents/answer" && options.agents?.answer) {
          const b = (body ?? {}) as { id?: unknown; answer?: unknown };
          const { id, answer } = b;
          if (typeof id !== "string") throw new BadRequest("Name a question to answer");
          if (answer !== "yes" && answer !== "all" && answer !== "no")
            throw new BadRequest("The answer is yes, all or no");
          options.agents.answer(id, answer);
          return send(res, 200, "application/json", JSON.stringify({ ok: true }));
        }
        if (url.pathname === "/api/agents/models" && options.agents?.fetchModels) {
          if (!sameOrigin(req, host)) return send(res, 403, "text/plain", "Forbidden");
          const b = (body ?? {}) as Record<string, unknown>;
          if (typeof b.provider !== "string" || !b.provider.trim())
            throw new BadRequest("Choose a provider");
          const found = await options.agents.fetchModels({
            provider: b.provider.trim(),
            ...(typeof b.apiKey === "string" && b.apiKey.trim() ? { apiKey: b.apiKey.trim() } : {}),
            ...(typeof b.baseUrl === "string" && b.baseUrl.trim()
              ? { baseUrl: b.baseUrl.trim() }
              : {}),
          });
          return send(res, 200, "application/json", JSON.stringify(found));
        }
        if (url.pathname === "/api/agents/login" && options.agents?.login) {
          if (!sameOrigin(req, host)) return send(res, 403, "text/plain", "Forbidden");
          const b = (body ?? {}) as Record<string, unknown>;
          if (typeof b.provider !== "string" || !b.provider.trim())
            throw new BadRequest("Choose a provider");
          const next = await options.agents.login({
            provider: b.provider.trim(),
            ...(typeof b.apiKey === "string" && b.apiKey.trim() ? { apiKey: b.apiKey.trim() } : {}),
            ...(typeof b.baseUrl === "string" && b.baseUrl.trim()
              ? { baseUrl: b.baseUrl.trim() }
              : {}),
            ...(typeof b.model === "string" && b.model.trim() ? { model: b.model.trim() } : {}),
          });
          return send(res, 200, "application/json", JSON.stringify(next));
        }
        if (url.pathname === "/api/agents/logout" && options.agents?.logout) {
          if (!sameOrigin(req, host)) return send(res, 403, "text/plain", "Forbidden");
          const b = (body ?? {}) as Record<string, unknown>;
          const provider =
            typeof b.provider === "string" && b.provider.trim() ? b.provider.trim() : undefined;
          const next = await options.agents.logout(provider);
          return send(res, 200, "application/json", JSON.stringify(next));
        }
        if (url.pathname === "/api/prompt/stop" && options.onStop) {
          options.onStop();
          return send(res, 200, "application/json", JSON.stringify({ ok: true }));
        }
        if (url.pathname === "/api/prompt/undo" && options.onUndo) {
          const id = (body as { id?: unknown } | undefined)?.id;
          if (typeof id !== "string") throw new BadRequest("Name a change to undo");
          return send(res, 200, "application/json", JSON.stringify(await options.onUndo(id)));
        }
        return send(res, 404, "text/plain", "Not found");
      }
      if (req.method === "DELETE" && url.pathname === "/api/selections") {
        const next = await clearSelections(options.root);
        emit("selections", next);
        return send(res, 200, "application/json", JSON.stringify(next));
      }
      if (req.method === "DELETE" && url.pathname === "/api/drawings") {
        const slug = url.searchParams.get("slug") ?? undefined;
        const next = await clearDrawings(options.root, slug);
        emit("drawings", next);
        return send(res, 200, "application/json", JSON.stringify(next));
      }
      if (req.method === "GET") {
        const snap = /^\/api\/snapshots\/([a-z0-9-]+)\.png$/.exec(url.pathname);
        if (snap) {
          try {
            const png = await readFile(join(tmpdir(), "diatomic-snapshots", `${snap[1]}.png`));
            res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
            res.end(png);
            return;
          } catch {
            return send(res, 404, "text/plain", "Snapshot not found");
          }
        }
      }
      switch (url.pathname) {
        case "/":
        case "/brand": {
          const partial =
            url.searchParams.get("partial") === "1" || req.headers["x-diatomic-partial"] === "1";
          const metaDir = projectRoot || dirname(options.root);
          const [info, ws, liveOpts] = await Promise.all([
            projectMeta(metaDir),
            loadWorkspace(options.root),
            live ? liveOptions(live, metaDir, { skipRecent: partial }) : Promise.resolve(undefined),
          ]);
          return send(
            res,
            200,
            "text/html; charset=utf-8",
            renderGallery(ws, {
              live: true,
              ...(liveOpts ?? {}),
              recentEdits: orderedRecentEdits(),
              projectName: info.name,
              projectKey: metaDir,
              ...(info.branch ? { branch: info.branch } : {}),
              agent: currentStatus(),
              initialView: url.pathname === "/brand" ? "brand" : "canvas",
              ...(partial ? { partial: true } : {}),
            }),
          );
        }
        case "/events":
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "cache-control": "no-cache",
            connection: "keep-alive",
          });
          res.write(": connected\n\n");
          res.write(`event: status\ndata: ${JSON.stringify(currentStatus())}\n\n`);
          res.write(`event: chat-history\ndata: ${JSON.stringify(chatHistory)}\n\n`);
          clients.add(res);
          req.on("close", () => clients.delete(res));
          return;
        case "/api/agents": {
          // Listing an agent's models starts it, so another site mustn't be able to ask.
          if (!sameOrigin(req, host)) return send(res, 403, "text/plain", "Forbidden");
          if (!options.agents) return send(res, 404, "text/plain", "Not found");
          const about = url.searchParams.get("agent") ?? undefined;
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(await options.agents.describe(about)),
          );
        }
        case "/api/chat":
          return send(res, 200, "application/json", JSON.stringify(chatHistory));
        case "/api/prototypes":
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(await loadPrototypes(options.root)),
          );
        case "/api/selections":
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(await loadSelections(options.root)),
          );
        case "/api/drawings": {
          const all = await loadDrawings(options.root);
          const slug = url.searchParams.get("slug");
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(slug ? all.filter((d) => d.slug === slug) : all),
          );
        }
        case "/api/workspace": {
          const ws = await loadWorkspace(options.root);
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(
              {
                theme: ws.theme,
                components: ws.components,
                ...(ws.brand ? { brand: ws.brand } : {}),
              },
              null,
              2,
            ),
          );
        }
        case "/api/brand": {
          const ws = await loadWorkspace(options.root);
          return send(
            res,
            200,
            "application/json",
            JSON.stringify({ brand: ws.brand ?? null }, null, 2),
          );
        }
        case "/export/brand.md": {
          const ws = await loadWorkspace(options.root);
          if (!ws.brand) return send(res, 404, "text/plain", "No brand guidelines saved yet");
          return send(res, 200, "text/markdown; charset=utf-8", renderBrandMarkdown(ws.brand));
        }
        case "/export/tokens.json":
          return send(
            res,
            200,
            "application/json",
            JSON.stringify(exportDtcg((await loadWorkspace(options.root)).tokens), null, 2),
          );
        case "/export/tokens.css":
          return send(
            res,
            200,
            "text/css",
            exportCssVariables((await loadWorkspace(options.root)).tokens),
          );
        case "/export/components.css": {
          const ws = await loadWorkspace(options.root);
          const css = ws.components.flatMap((c) =>
            c.spec ? [exportComponentCss(c.spec, ws.tokens)] : [],
          );
          return send(res, 200, "text/css", [exportCssVariables(ws.tokens), ...css].join("\n\n"));
        }
        case "/healthz":
          return send(res, 200, "text/plain", "ok");
        default:
          return send(res, 404, "text/plain", "Not found");
      }
    } catch (error) {
      const status = error instanceof BadRequest || req.method === "POST" ? 400 : 500;
      return send(res, status, "text/plain", (error as Error).message);
    }
  });

  // Reload every open page shortly after the workspace changes.
  let timer: NodeJS.Timeout | undefined;
  let touched = new Set<string>();
  const watcher = watch(options.root, { recursive: true }, (_event, file) => {
    if (file) touched.add(file.toString().split(sep).join("/"));
    clearTimeout(timer);
    timer = setTimeout(() => {
      const files = [...touched].filter((f) => /^components\/[^/]+\.json$/.test(f));
      const examplesTouched = [...touched].filter((f) => new RegExp(`^${EXAMPLES_DIR}/`).test(f));
      touched = new Set();
      void slugsFor(files).then((slugs) => {
        if (slugs.length) {
          recordRecent(slugs, "file");
          emit("changed", { slugs });
        }
        if (!examplesTouched.length || !live) notify();
      });
      // Examples files are per-component; coalesce rebuilds so onBuild notifies once.
      if (examplesTouched.length) rebuildForExamples();
    }, 80);
  });

  const attempts = options.portAttempts ?? 10;
  let port = options.port ?? 4800;
  for (let i = 0; ; i++) {
    try {
      await new Promise<void>((done, fail) => {
        server.once("error", fail);
        server.listen(port, host, () => {
          server.off("error", fail);
          done();
        });
      });
      break;
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== "EADDRINUSE" ||
        i + 1 >= attempts ||
        port === 0
      ) {
        watcher.close();
        await live?.close();
        throw error;
      }
      port++;
    }
  }
  const actual = (server.address() as AddressInfo).port;
  return {
    url: `http://${host === "0.0.0.0" ? "localhost" : host}:${actual}/`,
    agentActivity({ tool, args, done }) {
      const a = (args ?? {}) as Record<string, unknown>;
      const files: string[] = [];
      for (const raw of [a.path, a.file]) {
        if (typeof raw === "string") {
          const abs = isAbsolute(raw) ? raw : join(projectPath, raw);
          files.push(relative(projectPath, abs).split(sep).join("/"));
        }
      }
      const name =
        (a.spec as { name?: unknown } | undefined)?.name ?? a.name ?? a.component ?? undefined;
      if (typeof name === "string") files.push(`components/${slugify(name)}.json`);
      const isWrite =
        /^(write|edit|component_save|component_examples_save|component_examples_generate|prototype_flag)$/.test(
          tool,
        );
      if (isWrite) {
        const now = Date.now();
        for (const f of files) recentAgentFiles.set(f, now);
      }
      if ((tool === "component_examples_save" || tool === "component_examples_generate") && done) {
        rebuildForExamples();
      }
      void slugsFor(files).then((slugs) => {
        if (isWrite && slugs.length) {
          recordRecent(slugs, "agent");
          if (done) notify();
        }
        emit("agent", { tool, slugs, done });
      });
    },
    async focus(target) {
      const out = new Set<string>();
      const build = live ? await live.current() : undefined;
      const ws = await loadWorkspace(options.root);
      if (target.slug) {
        if (
          build?.components.some((c) => c.slug === target.slug) ||
          ws.components.some((c) => c.spec?.slug === target.slug)
        ) {
          out.add(target.slug);
        }
      }
      if (target.file) {
        const abs = isAbsolute(target.file) ? target.file : join(projectPath, target.file);
        const rel = relative(projectPath, abs).split(sep).join("/");
        let found = await slugsFor([rel]);
        if (!found.length && live) {
          await live.rebuild();
          found = await slugsFor([rel]);
        }
        for (const s of found) out.add(s);
      }
      if (target.component && !out.size) {
        const want = target.component.trim().toLowerCase();
        const wantSlug = slugify(target.component);
        for (const c of build?.components ?? []) {
          if (
            c.slug === wantSlug ||
            c.name.toLowerCase() === want ||
            c.file.toLowerCase().endsWith(`/${want}`)
          ) {
            out.add(c.slug);
          }
        }
        for (const c of ws.components) {
          if (c.spec && (c.spec.slug === wantSlug || c.spec.name.toLowerCase() === want)) {
            out.add(c.spec.slug);
          }
        }
      }
      const slugs = [...out];
      if (slugs.length) emit("open", { slugs });
      return slugs;
    },
    setAgentStatus(next) {
      status = next;
      emit("status", next);
    },
    pushChat(message) {
      const idx = chatHistory.findIndex((m) => m.id === message.id);
      if (idx >= 0) chatHistory[idx] = message;
      else chatHistory.push(message);
      if (chatHistory.length > MAX_CHAT_HISTORY) {
        chatHistory = chatHistory.slice(-MAX_CHAT_HISTORY);
      }
      emit("chat", message);
    },
    clearChat() {
      chatHistory = [];
      emit("chat-history", chatHistory);
    },
    close: async () => {
      clearTimeout(timer);
      clearTimeout(exampleRebuildTimer);
      watcher.close();
      await live?.close();
      for (const client of clients) client.end();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

class BadRequest extends Error {}

/** Same origin, on a local or configured host name (which also stops DNS rebinding). */
function sameOrigin(req: IncomingMessage, host: string): boolean {
  let hostname: string;
  try {
    hostname = new URL(`http://${req.headers.host ?? ""}`).hostname;
  } catch {
    return false;
  }
  const allowed = new Set(["127.0.0.1", "localhost", "[::1]", host]);
  if (!allowed.has(hostname)) return false;
  const fetchSite = req.headers["sec-fetch-site"];
  if (typeof fetchSite === "string" && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 64 * 1024) throw new BadRequest("Body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BadRequest("Body must be JSON");
  }
}

/** The project's index and where its frames are, or why the frames can't run. */
async function liveOptions(
  live: LiveProject,
  root: string,
  options: { skipRecent?: boolean } = {},
): Promise<{ project: LiveBuild; recent: string[]; frameOrigin?: string; frameError?: string }> {
  const project = await live.current();
  const recent = options.skipRecent ? [] : await recentlyChanged(project, root);
  try {
    return { project, recent, frameOrigin: await live.origin() };
  } catch (error) {
    return {
      project,
      recent,
      frameError: `The live preview couldn't start: ${(error as Error).message}`,
    };
  }
}

/** The project's frames, most recently changed file first: what you're probably working on. */
async function recentlyChanged(build: LiveBuild, root: string): Promise<string[]> {
  const times = await Promise.all(
    build.components.map(async (c) => {
      const files = [c.file, ...(c.stories ? [c.stories] : [])];
      const ms = await Promise.all(
        files.map((f) =>
          stat(join(root, f)).then(
            (s) => s.mtimeMs,
            () => 0,
          ),
        ),
      );
      return { slug: c.slug, at: Math.max(...ms), ok: !c.error };
    }),
  );
  return times.sort((a, b) => Number(b.ok) - Number(a.ok) || b.at - a.at).map((t) => t.slug);
}

const execFileAsync = promisify(execFile);

type ProjectMeta = { name: string; branch?: string };
const metaCache = new Map<string, { at: number; meta: Promise<ProjectMeta> }>();

/** Project name and branch, re-read at most every few seconds: the page reloads on every save. */
function projectMeta(dir: string): Promise<ProjectMeta> {
  const hit = metaCache.get(dir);
  if (hit && Date.now() - hit.at < 5000) return hit.meta;
  const meta = readProjectMeta(dir);
  metaCache.set(dir, { at: Date.now(), meta });
  return meta;
}

async function readProjectMeta(dir: string): Promise<ProjectMeta> {
  let name = basename(dir);
  try {
    const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8")) as { name?: unknown };
    if (typeof pkg.name === "string" && pkg.name.trim()) name = pkg.name.trim();
  } catch {
    // No package.json: folder name is fine.
  }
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: dir,
      timeout: 1500,
    });
    const branch = stdout.trim();
    if (branch && branch !== "HEAD") return { name, branch };
  } catch {
    // Not a git repo or git unavailable.
  }
  return { name };
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    "content-type": type,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(body);
}
