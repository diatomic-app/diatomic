/**
 * Runs in the frame for one of the project's Vue components, with the project's Vue: renders
 * the component in each of its variants (or its Storybook stories), catches errors per example,
 * and reports to the canvas (frame-core). In a Nuxt project it also registers the project's
 * auto-imported components and stand-ins for Nuxt's own (NuxtLink, ClientOnly, NuxtImg).
 */

import { startReporting } from "./frame-core.js";

// biome-ignore lint/suspicious/noExplicitAny: Vue comes from the project, untyped here.
type AnyVue = any;

export interface VueMountConfig {
  module?: Record<string, unknown>;
  name?: string;
  props?: Record<string, string[]>;
  stories?: Record<string, unknown>;
  label: string;
  page?: boolean;
  /** The project's vue-router, when it has one: frames get an in-memory router at "/". */
  router?: AnyVue;
  /** Nuxt: auto-imported components, from import.meta.glob, by file path. */
  components?: Record<string, () => Promise<unknown>>;
  nuxt?: boolean;
}

interface Example {
  title: string;
  render: () => unknown;
}

const MAX_VALUES = 8;
const VOID_NAME =
  /(input|textarea|switch|checkbox|radio|slider|separator|progress|avatar|image|img|icon|spinner|skeleton)$/i;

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
function memoryRouter(VueRouter: AnyVue): AnyVue {
  const blank = { render: () => null };
  return VueRouter.createRouter({
    history: VueRouter.createMemoryHistory(),
    routes: [{ path: "/:pathMatch(.*)*", name: "preview", component: blank }],
  });
}

export async function mountVue(Vue: AnyVue, config: VueMountConfig): Promise<void> {
  const { createApp, h, defineComponent, defineAsyncComponent, ref, onErrorCaptured } = Vue;
  const root = document.getElementById("root") as HTMLElement;
  const errors: string[] = [];

  const Boundary = defineComponent({
    props: { title: String },
    setup(props: { title: string }, { slots }: AnyVue) {
      const error = ref(null);
      onErrorCaptured((e: Error) => {
        error.value = e as never;
        errors.push(`${props.title}: ${e.message}`);
        return false;
      });
      return () =>
        error.value ? h("pre", { class: "dt-error" }, String(error.value)) : slots.default?.();
    },
  });

  const examples: Example[] = [];
  let problem = "";
  if (config.stories) {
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
    const component = config.module?.default;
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
                ? h(component, { "aria-label": config.label, placeholder: config.label, ...p })
                : h(component, p, { default: () => config.label }),
          });
        }
    }
  }

  const App = defineComponent({
    render: () => {
      if (config.page) {
        const Page = config.module?.default;
        return h(
          "div",
          { class: "dt-page" },
          Page
            ? h(Boundary, { title: config.label }, () => h(Page))
            : h("pre", { class: "dt-error" }, "This page has no default export"),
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
    for (const [path, load] of Object.entries(config.components ?? {}))
      app.component(nuxtName(path), defineAsyncComponent(load));
  }
  if (config.router) {
    const router = memoryRouter(config.router);
    app.use(router);
    try {
      await router.push("/");
      await router.isReady();
    } catch (error) {
      errors.push(`Router: ${(error as Error).message}`);
    }
  }
  app.mount(root);
  startReporting(root, errors);
}
