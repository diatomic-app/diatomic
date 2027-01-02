/**
 * Stand-ins for framework modules that only work inside the whole app (routers, server
 * helpers), so a component that imports them still renders on its own in a frame. They do
 * nothing: links don't navigate, routers stay on "/".
 */

import type { Plugin } from "vite";

const NEXT: Record<string, string> = {
  "next/link": `import { createElement, forwardRef } from "react";
const Link = forwardRef(function Link({ href, prefetch, replace, scroll, shallow, passHref, legacyBehavior, locale, ...rest }, ref) {
  return createElement("a", { ...rest, ref, href: typeof href === "string" ? href : (href && href.pathname) || "#" });
});
export default Link;`,
  "next/image": `import { createElement, forwardRef } from "react";
const Image = forwardRef(function Image({ src, fill, priority, quality, placeholder, blurDataURL, loader, unoptimized, ...rest }, ref) {
  const style = fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", ...rest.style } : rest.style;
  return createElement("img", { ...rest, ref, style, src: typeof src === "string" ? src : src && src.src });
});
export default Image;`,
  "next/head": "export default function Head() { return null; }",
  "next/navigation": `const router = { push() {}, replace() {}, back() {}, forward() {}, refresh() {}, prefetch() {} };
export const useRouter = () => router;
const at = () => globalThis.__diatomicRoute || {};
export const usePathname = () => at().path || "/";
export const useSearchParams = () => new URLSearchParams(at().query || {});
export const useParams = () => at().params || {};
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export function redirect(to) { throw new Error("redirect(" + to + ") runs on the server; the preview can't follow it."); }
export const permanentRedirect = redirect;
export function notFound() { throw new Error("notFound() runs on the server; the preview can't follow it."); }`,
  "next/router": `const at = () => globalThis.__diatomicRoute || {};
const router = {
  get pathname() { return at().path || "/"; },
  get route() { return at().path || "/"; },
  get asPath() { return at().path || "/"; },
  get query() { return { ...(at().query || {}), ...(at().params || {}) }; },
  isReady: true,
  push: async () => true, replace: async () => true, back() {}, reload() {}, prefetch: async () => {},
  events: { on() {}, off() {}, emit() {} }
};
export const useRouter = () => router;
export default router;`,
};

const NEXT_THEMES: Record<string, string> = {
  "next-themes": `import { createElement, useEffect, useState } from "react";
const read = () => (typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light");
export function ThemeProvider({ children }) { return createElement("div", { style: { display: "contents" } }, children); }
export function useTheme() {
  const [theme, setThemeState] = useState(read);
  useEffect(() => {
    if (typeof MutationObserver === "undefined") return;
    const obs = new MutationObserver(() => setThemeState(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-theme"] });
    return () => obs.disconnect();
  }, []);
  const setTheme = (next) => {
    if (next === "dark" || next === "light") {
      setThemeState(next);
      if (typeof document !== "undefined") {
        document.documentElement.classList.toggle("dark", next === "dark");
        document.documentElement.classList.toggle("light", next === "light");
      }
    }
  };
  return { theme, resolvedTheme: theme, systemTheme: theme, themes: ["light", "dark", "system"], setTheme };
}`,
};

const REACT_ROUTER_CORE = `import { createElement, forwardRef } from "react";
const at = () => globalThis.__diatomicRoute || {};
const toHref = (to) => typeof to === "string" ? to : (to && to.pathname) || "#";
export const Link = forwardRef(function Link({ to, replace, state, preventScrollReset, relative, reloadDocument, unstable_viewTransition, ...rest }, ref) {
  return createElement("a", { ...rest, ref, href: toHref(to) });
});
export const NavLink = forwardRef(function NavLink({ to, className, style, children, end, caseSensitive, ...rest }, ref) {
  const href = toHref(to);
  const isActive = href === (at().path || "/");
  const cls = typeof className === "function" ? className({ isActive, isPending: false, isTransitioning: false }) : className;
  const st = typeof style === "function" ? style({ isActive, isPending: false, isTransitioning: false }) : style;
  const content = typeof children === "function" ? children({ isActive, isPending: false, isTransitioning: false }) : children;
  return createElement("a", { ...rest, ref, href, className: cls, style: st, "aria-current": isActive ? "page" : undefined }, content);
});
export function Outlet() { return null; }
export function BrowserRouter({ children }) { return children ?? null; }
export function HashRouter({ children }) { return children ?? null; }
export function MemoryRouter({ children }) { return children ?? null; }
export function Routes({ children }) { return children ?? null; }
export function Route({ element, Component }) { return element ?? (Component ? createElement(Component) : null); }
export function Navigate() { return null; }
export const useNavigate = () => () => {};
export const useLocation = () => ({ pathname: at().path || "/", search: "", hash: "", state: null, key: "preview" });
export const useParams = () => at().params || {};
export const useSearchParams = () => [new URLSearchParams(at().query || {}), () => {}];
export const useMatches = () => [];
export const useLoaderData = () => undefined;
export const useRouteError = () => undefined;
export const useNavigation = () => ({ state: "idle", location: undefined, formMethod: undefined, formAction: undefined });
export const useHref = (to) => toHref(to);
export const useResolvedPath = (to) => ({ pathname: toHref(to), search: "", hash: "" });
export const useMatch = () => null;`;

const REACT_ROUTER: Record<string, string> = {
  "react-router": REACT_ROUTER_CORE,
  "react-router-dom": REACT_ROUTER_CORE,
};

const NUXT_IMPORTS = `export * from "vue";
import { ref } from "vue";
const at = globalThis.__diatomicRoute || {};
const route = { path: at.path || "/", fullPath: at.path || "/", params: at.params || {}, query: at.query || {}, hash: "", name: "index", meta: {} };
export const useRoute = () => route;
export const useRouter = () => ({ push: async () => {}, replace: async () => {}, back() {}, go() {}, currentRoute: ref(route) });
export const navigateTo = async () => {};
export const useHead = () => {};
export const useSeoMeta = () => {};
export const definePageMeta = () => {};
const states = new Map();
export const useState = (key, init) => {
  if (!states.has(key)) states.set(key, ref(init ? init() : undefined));
  return states.get(key);
};
export const useRuntimeConfig = () => ({ public: {}, app: {} });
export const useNuxtApp = () => ({ $config: { public: {} }, provide() {}, hook() {} });
const data = () => ({ data: ref(null), pending: ref(false), status: ref("idle"), error: ref(null), refresh: async () => {}, execute: async () => {} });
export const useFetch = data;
export const useAsyncData = data;
export const useLazyFetch = data;
export const useLazyAsyncData = data;
export const useCookie = (name, options) => useState("cookie:" + name, () => options && options.default && options.default());
export async function $fetch() { throw new Error("$fetch calls your server; the preview has none."); }`;

const NUXT: Record<string, string> = { "#imports": NUXT_IMPORTS, "#app": NUXT_IMPORTS };

const KIT_PAGE = `(() => { const at = globalThis.__diatomicRoute || {}; const url = new URL(location.origin + (at.path || "/")); for (const [k, v] of Object.entries(at.query || {})) url.searchParams.set(k, v); return { url, params: at.params || {}, route: { id: at.path || "/" }, status: 200, error: null, data: {}, form: null, state: {} }; })()`;

const SVELTEKIT: Record<string, string> = {
  "$app/navigation": `export async function goto() {}
export async function invalidate() {}
export async function invalidateAll() {}
export async function preloadData() { return { type: "loaded", status: 200, data: {} }; }
export async function preloadCode() {}
export function beforeNavigate() {}
export function afterNavigate() {}
export function onNavigate() {}
export function pushState() {}
export function replaceState() {}
export function disableScrollHandling() {}`,
  "$app/stores": `import { readable } from "svelte/store";
export const page = readable(${KIT_PAGE});
export const navigating = readable(null);
export const updated = { subscribe: readable(false).subscribe, check: async () => false };
export function getStores() { return { page, navigating, updated }; }`,
  "$app/state": `export const page = ${KIT_PAGE};
export const navigating = { from: null, to: null, type: null, willUnload: null, delta: null, complete: null };
export const updated = { current: false, check: async () => false };`,
  "$app/environment":
    'export const browser = true;\nexport const dev = true;\nexport const building = false;\nexport const version = "preview";',
  "$app/paths":
    'export const base = "";\nexport const assets = "";\nexport const resolve = (p) => p;\nexport const resolveRoute = (p) => p;',
  "$env/dynamic/public": "export const env = {};",
};

const PREFIX = "\0diatomic-stub:";
const key = (id: string) => id.replace(/[^a-zA-Z0-9]+/g, "_");

/** Stub the router and server modules of the frameworks the project uses. */
export function stubPlugin(deps: Set<string>): Plugin {
  const stubs: Record<string, string> = {
    ...(deps.has("next") ? NEXT : {}),
    ...(deps.has("next-themes") ? NEXT_THEMES : {}),
    ...(deps.has("react-router") || deps.has("react-router-dom") ? REACT_ROUTER : {}),
    ...(deps.has("nuxt") ? NUXT : {}),
    ...(deps.has("@sveltejs/kit") ? SVELTEKIT : {}),
  };
  return {
    name: "diatomic:stubs",
    enforce: "pre",
    // The module id goes in a URL, where "#" would start a fragment: keep it to letters.
    resolveId(id) {
      return id in stubs ? PREFIX + key(id) : undefined;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return undefined;
      const name = Object.keys(stubs).find((s) => key(s) === id.slice(PREFIX.length));
      return name ? stubs[name] : undefined;
    },
  };
}
