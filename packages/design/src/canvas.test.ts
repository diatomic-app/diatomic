import { mkdtemp } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderGallery } from "./gallery.js";
import { startPreview } from "./preview.js";
import {
  addComment,
  initWorkspace,
  loadComments,
  loadLayout,
  loadWorkspace,
  normalizeLayout,
  updateComment,
} from "./workspace.js";

async function workspace(): Promise<string> {
  const root = join(await mkdtemp(join(tmpdir(), "diatomic-canvas-")), "diatomic");
  await initWorkspace(root);
  return root;
}

function post(
  url: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  return new Promise((done, fail) => {
    const req = request(
      new URL(path, url),
      { method: "POST", headers: { "content-type": "application/json", ...headers } },
      (res) => {
        let text = "";
        res.on("data", (d) => {
          text += d;
        });
        res.on("end", () => done({ status: res.statusCode ?? 0, text }));
      },
    );
    req.on("error", fail);
    req.end(JSON.stringify(body));
  });
}

describe("canvas page", () => {
  it("has the four sidebar panels and a frame per component", async () => {
    const root = await workspace();
    await addComment(root, { slug: "button", x: 10, y: 20, text: "Too <b>bold</b>" });
    const html = renderGallery(await loadWorkspace(root), { live: true });
    for (const panel of ["library", "components", "comments", "layout"])
      expect(html).toContain(`data-panel="${panel}"`);
    expect(html.match(/class="frame"/g)).toHaveLength(5);
    expect(html).toContain('data-slug="icon-button"');
    expect(html).toContain('class="cpin"');
    expect(html).toContain("Too &#60;b&#62;bold");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain('data-live="true"');
  });
});

describe("layout and comments on disk", () => {
  it("drops malformed layout entries", () => {
    expect(
      normalizeLayout({
        arrange: "spiral",
        frames: { ok: { x: 1.6, y: 2 }, "../x": { x: 1, y: 1 }, bad: { x: "1", y: 2 } },
      }),
    ).toEqual({ arrange: "grid", frames: { ok: { x: 2, y: 2 } } });
  });

  it("adds, replies to and resolves comments", async () => {
    const root = await workspace();
    const c = await addComment(root, { slug: "card", x: 5, y: 5, text: " Needs more padding " });
    expect(c.text).toBe("Needs more padding");
    await updateComment(root, c.id, { reply: "Done", author: "Diatomic", resolved: true });
    const [saved] = await loadComments(root);
    expect(saved).toMatchObject({
      resolved: true,
      replies: [{ author: "Diatomic", text: "Done" }],
    });
    await expect(addComment(root, { slug: "card", text: "" })).rejects.toThrow(/needs text/);
    await expect(addComment(root, { slug: "../x", text: "hi" })).rejects.toThrow(/slug/);
  });
});

describe("preview API", () => {
  it("saves layout and comments from the page, and refuses other origins", async () => {
    const root = await workspace();
    const server = await startPreview({ root, port: 0 });
    try {
      const layout = await post(server.url, "/api/layout", {
        arrange: "row",
        frames: { card: { x: 100, y: 50 } },
      });
      expect(layout.status).toBe(200);
      expect(await loadLayout(root)).toEqual({
        arrange: "row",
        frames: { card: { x: 100, y: 50 } },
      });

      const made = await post(server.url, "/api/comments", {
        slug: "card",
        x: 1,
        y: 2,
        text: "Hi",
      });
      const comment = JSON.parse(made.text);
      expect(comment).toMatchObject({ slug: "card", text: "Hi", author: "you" });
      const resolved = await post(server.url, `/api/comments/${comment.id}`, { resolved: true });
      expect(JSON.parse(resolved.text).resolved).toBe(true);

      const evil = await post(server.url, "/api/layout", {}, { origin: "https://evil.example" });
      expect(evil.status).toBe(403);
      const rebind = await post(server.url, "/api/layout", {}, { host: "evil.example" });
      expect(rebind.status).toBe(403);
      const missing = await post(server.url, "/api/comments/nope", { resolved: true });
      expect(missing.status).toBe(400);
    } finally {
      await server.close();
    }
  });
});
