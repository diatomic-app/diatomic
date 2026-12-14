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
export const usePathname = () => "/";
export const useSearchParams = () => new URLSearchParams();
export const useParams = () => ({});
export const useSelectedLayoutSegment = () => null;
export const useSelectedLayoutSegments = () => [];
export function redirect(to) { throw new Error("redirect(" + to + ") runs on the server; the preview can't follow it."); }
export const permanentRedirect = redirect;
export function notFound() { throw new Error("notFound() runs on the server; the preview can't follow it."); }`,
  "next/router": `const router = { pathname: "/", route: "/", asPath: "/", query: {}, isReady: true,
  push: async () => true, replace: async () => true, back() {}, reload() {}, prefetch: async () => {},
  events: { on() {}, off() {}, emit() {} } };
export const useRouter = () => router;
export default router;`,
};

const NUXT_IMPORTS = `export * from "vue";
import { ref } from "vue";
const route = { path: "/", fullPath: "/", params: {}, query: {}, hash: "", name: "index", meta: {} };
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

const PREFIX = "\0diatomic-stub:";
const key = (id: string) => id.replace(/[^a-zA-Z0-9]+/g, "_");

/** Stub the router and server modules of the frameworks the project uses. */
export function stubPlugin(deps: Set<string>): Plugin {
  const stubs: Record<string, string> = {
    ...(deps.has("next") ? NEXT : {}),
    ...(deps.has("nuxt") ? NUXT : {}),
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
