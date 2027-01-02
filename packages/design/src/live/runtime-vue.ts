/**
 * Runs in the frame for one of the project's Vue components, with the project's Vue: renders
 * the component in each of its variants (or its Storybook stories), catches errors per example,
 * and reports to the canvas (frame-core). In a Nuxt project it also registers the project's
 * auto-imported components and stand-ins for Nuxt's own (NuxtLink, ClientOnly, NuxtImg).
 */

import {
  dataHint,
  detectOverlay,
  type FrameExample,
  MAX_VALUES,
  overlayCallbacks,
  previewFailed,
  providerHint,
  type ShellModule,
  shellFallback,
  startReporting,
  VOID_NAME,
} from "./frame-core.js";

// biome-ignore lint/suspicious/noExplicitAny: Vue comes from the project, untyped here.
type AnyVue = any;

export interface VueMountConfig {
  module?: Record<string, unknown>;
  name?: string;
  props?: Record<string, string[]>;
  stories?: Record<string, unknown>;
  label: string;
  page?: boolean;
  /** Saved example data: rendered instead of the guessed variants (or the page's props). */
  examples?: FrameExample[];
  /** The app's shell (App.vue, app.vue) to render the page in. */
  shell?: ShellModule;
  /** The project's vue-router, when it has one: frames get an in-memory router at "/". */
  router?: AnyVue;
  /** Nuxt: auto-imported components, from import.meta.glob, by file path. */
  components?: Record<string, () => Promise<unknown>>;
  nuxt?: boolean;
  /** The project's frame wrapper, if any. */
  preview?: { default?: unknown; __failed?: string };
}

interface Example {
  title: string;
  render: () => unknown;
}

/** Nuxt's name for a component file: components/base/Button.vue → BaseButton. */
export function nuxtName(path: string): string {
  const inside = path.replace(/^.*?\/components\//, "").replace(/\.vue$/, "");
  const parts = inside
    .split("/")
    .filter((p) => p && p !== "index")
    .map((p) => p.replace(/(^|[-_])(\w)/g, (_m, _s, c: string) => c.toUpperCase()));
  // A file named after its folders isn't prefixed twice (base/BaseButton.vue → BaseButton).
  const last = parts.pop() ?? "";
  const prefix = parts.join("");
  return last.startsWith(prefix) ? last : prefix + last;
}

/** A router that stays at "/" and matches any path, so useRoute() and $route work alone. */
function memoryRouter(VueRouter: AnyVue, page?: unknown, route?: FrameExample["route"]): AnyVue {
  const blank = { render: () => null };
  const routes = [{ path: "/:pathMatch(.*)*", name: "preview", component: page ?? blank }];
  // Example params: a route whose pattern turns the example's path back into them
  // ("/album/vancouver" with { album: "vancouver" } is "/album/:album").
  if (route?.path && route.params) {
    let pattern = route.path;
    for (const [key, value] of Object.entries(route.params))
      pattern = pattern.replace(`/${value}`, `/:${key}`);
    routes.unshift({ path: pattern, name: "example", component: page ?? blank });
  }
  return VueRouter.createRouter({ history: VueRouter.createMemoryHistory(), routes });
}

/** Where an example puts the router, with its query string. */
function examplePath(route?: FrameExample["route"]): string {
  const query = new URLSearchParams(route?.query ?? {}).toString();
  return (route?.path ?? "/") + (query ? `?${query}` : "");
}

export async function mountVue(Vue: AnyVue, config: VueMountConfig): Promise<void> {
  const { createApp, h, defineComponent, defineAsyncComponent, ref, onErrorCaptured } = Vue;
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];
  const notes: string[] = [];

  // With a fallback (the page alone, for a page in its layout), an error shows the fallback.
  const Boundary = defineComponent({
    props: { title: String, fallback: Function },
    setup(props: { title: string; fallback?: () => unknown }, { slots }: AnyVue) {
      const error = ref(null);
      onErrorCaptured((e: Error) => {
        error.value = e as never;
        if (props.fallback) notes.push(shellFallback(e.message));
        else {
          errors.push(`${props.title}: ${e.message}`);
          const hint = providerHint(e.message, Boolean(config.preview)) ?? dataHint(e.message);
          if (hint && !notes.includes(hint)) notes.push(hint);
        }
        return false;
      });
      return () =>
        error.value
          ? props.fallback
            ? h(Boundary, { title: props.title }, () => props.fallback?.())
            : h("pre", { class: "dt-error" }, String(error.value))
          : slots.default?.();
    },
  });
  const Page = config.page ? config.module?.default : undefined;
  const pageProps = config.examples?.[0]?.props ?? {};
  const Shell = config.shell && !config.shell.__failed ? config.shell.default : undefined;
  if (config.shell?.__failed) notes.push(shellFallback(config.shell.__failed));
  if (config.preview?.__failed) notes.push(previewFailed(config.preview.__failed));

  const examples: Example[] = [];
  let problem = "";
  const exampleComponent = config.module?.[config.name ?? ""] ?? config.module?.default;
  const renderVueExample = (
    component: AnyVue,
    props: Record<string, unknown>,
    slotText?: string,
  ) => {
    const overlay = detectOverlay(config.name ?? "", props);
    if (!overlay) {
      return slotText !== undefined
        ? h(component, props, { default: () => slotText })
        : h(component, props);
    }
    const isOpen = ref(overlay.initialOpen);
    const setOpen = (v: boolean) => {
      isOpen.value = v;
    };
    const nextProps = {
      ...overlayCallbacks(setOpen, props),
      [overlay.openProp]: isOpen.value,
      [`onUpdate:${overlay.openProp}`]: (v: unknown) => setOpen(Boolean(v)),
    };
    return isOpen.value
      ? slotText !== undefined
        ? h(component, nextProps, { default: () => slotText })
        : h(component, nextProps)
      : h(
          "button",
          {
            type: "button",
            style:
              "padding:6px 12px;border:1px solid rgba(128,128,128,.4);border-radius:6px;background:transparent;color:inherit;cursor:pointer",
            onClick: () => setOpen(true),
          },
          `Open ${config.label}`,
        );
  };

  if (config.examples?.length && exampleComponent && !config.page) {
    for (const ex of config.examples)
      examples.push({
        title: ex.name,
        render: () =>
          renderVueExample(exampleComponent, ex.props ?? {}, ex.children ?? config.label),
      });
  } else if (config.stories) {
    const meta = (config.stories.default ?? {}) as AnyVue;
    for (const [key, value] of Object.entries(config.stories)) {
      if (key === "default" || key === "__namedExportsOrder") continue;
      const story = (typeof value === "function" ? { render: value } : (value ?? {})) as AnyVue;
      const args = { ...(meta.args ?? {}), ...(story.args ?? {}) };
      const render = story.render ?? meta.render;
      examples.push({
        title: story.name ?? key.replace(/([a-z])([A-Z])/g, "$1 $2"),
        render: () =>
          typeof render === "function"
            ? h(defineComponent(render(args, { args })))
            : meta.component
              ? h(meta.component, args, { default: () => args.default ?? config.label })
              : null,
      });
    }
  } else if (!config.page) {
    const component = config.module?.[config.name ?? ""] ?? config.module?.default;
    if (!component) problem = `${config.name} has no default export`;
    else {
      const keys = Object.keys(config.props ?? {});
      const sizeKey = keys.find((k) => /^sizes?$/.test(k));
      const mainKey = keys.find((k) => k !== sizeKey);
      const mains = mainKey ? (config.props?.[mainKey] ?? []).slice(0, MAX_VALUES) : [undefined];
      const sizes = sizeKey ? (config.props?.[sizeKey] ?? []).slice(0, MAX_VALUES) : [undefined];
      const bare = VOID_NAME.test(config.name ?? "");
      for (const size of sizes)
        for (const main of mains) {
          const p: Record<string, unknown> = {};
          if (mainKey && main !== undefined) p[mainKey] = main;
          if (sizeKey && size !== undefined) p[sizeKey] = size;
          examples.push({
            title: [main, size].filter((v) => v !== undefined).join(" · ") || (config.name ?? ""),
            render: () =>
              bare
                ? renderVueExample(component, {
                    "aria-label": config.label,
                    placeholder: config.label,
                    ...p,
                  })
                : renderVueExample(component, p, config.label),
          });
        }
    }
  }

  const App = defineComponent({
    render: () => {
      if (config.page) {
        if (!Page)
          return h(
            "div",
            { class: "dt-page" },
            h("pre", { class: "dt-error" }, "This page has no default export"),
          );
        return h(
          "div",
          { class: "dt-page" },
          Shell
            ? h(Boundary, { title: config.label, fallback: () => h(Page, pageProps) }, () =>
                h(Shell),
              )
            : h(Boundary, { title: config.label }, () => h(Page, pageProps)),
        );
      }
      if (problem) return h("div", { class: "dt-grid" }, h("pre", { class: "dt-error" }, problem));
      return h(
        "div",
        { class: "dt-grid" },
        examples.map((ex) =>
          h("figure", { class: "dt-example" }, [
            h(
              "div",
              { class: "dt-slot" },
              h(Boundary, { title: ex.title }, () => ex.render()),
            ),
            h("figcaption", null, ex.title),
          ]),
        ),
      );
    },
  });

  const app = createApp(App);
  app.config.errorHandler = (e: Error) => errors.push(e.message);
  app.config.warnHandler = () => {};
  if (config.nuxt) {
    app.component("NuxtLink", (props: AnyVue, { slots, attrs }: AnyVue) =>
      h("a", { ...attrs, href: typeof props.to === "string" ? props.to : "#" }, slots.default?.()),
    );
    app.component("ClientOnly", (_p: unknown, { slots }: AnyVue) => slots.default?.());
    app.component("NuxtImg", (_p: unknown, { attrs }: AnyVue) => h("img", attrs));
    // In app.vue, the page goes where Nuxt puts it.
    app.component("NuxtPage", () => (Page ? h(Page, pageProps) : null));
    app.component("NuxtLayout", (_p: unknown, { slots }: AnyVue) => slots.default?.());
    for (const [path, load] of Object.entries(config.components ?? {}))
      app.component(nuxtName(path), defineAsyncComponent(load));
  }
  if (config.router) {
    // In App.vue, the page is what <RouterView> shows.
    const route = config.examples?.[0]?.route;
    const router = memoryRouter(config.router, Shell ? Page : undefined, route);
    app.use(router);
    try {
      await router.push(examplePath(route));
      await router.isReady();
    } catch (error) {
      errors.push(`Router: ${(error as Error).message}`);
    }
  }
  app.mount(root);
  startReporting(root, errors, notes);
}
