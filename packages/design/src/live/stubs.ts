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

const PREFIX = "\0diatomic-stub:";

/** Stub the router and server modules of the frameworks the project uses. */
export function stubPlugin(frameworks: { next: boolean }): Plugin {
  const stubs: Record<string, string> = frameworks.next ? NEXT : {};
  return {
    name: "diatomic:stubs",
    enforce: "pre",
    resolveId(id) {
      return id in stubs ? PREFIX + id : undefined;
    },
    load(id) {
      return id.startsWith(PREFIX) ? stubs[id.slice(PREFIX.length)] : undefined;
    },
  };
}
