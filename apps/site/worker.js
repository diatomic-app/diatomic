// Serves p5.js from the site's own origin. The bytes come from the pinned npm release on
// jsDelivr, are checked against a SHA-256 taken from the npm tarball, and are cached at the
// edge. Everything else is a static asset. Browsers never contact a third party.

const P5 = "2.4.0";
const CDN = `https://cdn.jsdelivr.net/npm/p5@${P5}`;

const FILES = {
  p5: {
    src: `${CDN}/lib/p5.min.js`,
    sha256: "52f7ebada940f4dfdaf5aef0026e42ed15681d5c41d4f2cb819ba38b119fd9f2",
    type: "text/javascript; charset=utf-8",
  },
  // p5 loads its error-message strings from ./<navigator.language>.json at startup.
  en: {
    src: `${CDN}/translations/en/extracted.json`,
    sha256: "fa2d224ecf520f3ad4da850ab723e8f343204d0dfdb7c5ee170c5700666bfbf2",
    type: "application/json; charset=utf-8",
  },
  "zh-CN": {
    src: `${CDN}/translations/zh-CN/extracted.json`,
    sha256: "5bf30425aa3b4e39b4ea3d3e087d3d0e5c60ac42459715cd895411e7bc9813c7",
    type: "application/json; charset=utf-8",
  },
};

const LANG_FILE = /^\/([A-Za-z]{2,3})(?:-[A-Za-z0-9]{2,8})?\.json$/;

export function pick(pathname) {
  if (pathname === `/vendor/p5.min.js`) return "p5";
  const m = LANG_FILE.exec(pathname);
  if (!m) return null;
  return m[1].toLowerCase() === "zh" ? "zh-CN" : "en";
}

async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function pinned(key, ctx) {
  const file = FILES[key];
  const cacheKey = new Request(`https://diatomic-site.cache/${P5}/${key}`);
  const cache = caches.default;
  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  const upstream = await fetch(file.src, { cf: { cacheTtl: 86400 } });
  if (!upstream.ok) return new Response("Upstream unavailable", { status: 502 });
  const body = await upstream.arrayBuffer();
  if ((await sha256(body)) !== file.sha256) {
    return new Response("Integrity check failed", { status: 502 });
  }
  const res = new Response(body, {
    headers: {
      "content-type": file.type,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    const key = pick(pathname);
    if (key && (request.method === "GET" || request.method === "HEAD")) {
      return pinned(key, ctx);
    }
    return env.ASSETS.fetch(request);
  },
};
