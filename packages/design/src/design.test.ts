import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkComponent, round } from "./a11y.js";
import { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
import { exportReact } from "./export-react.js";
import { renderGallery } from "./gallery.js";
import { startPreview } from "./preview.js";
import { instancesOf, renderInstance, resolveStyle } from "./render.js";
import { KINDS, normalizeSpec, SPEC_VERSION } from "./spec.js";
import { tokensFor } from "./theme.js";
import { initWorkspace, loadWorkspace, saveComponent, saveTheme } from "./workspace.js";

describe("normalizeSpec", () => {
  it("fills defaults and a slug", () => {
    const spec = normalizeSpec({ name: "Primary Button!", kind: "button", label: "Save" });
    expect(spec.slug).toBe("primary-button");
    expect(spec.states).toContain("disabled");
  });

  it("lists every problem at once", () => {
    expect(() => normalizeSpec({ kind: "slider" })).toThrow(
      /name is required.*kind must be one of/,
    );
    expect(() =>
      normalizeSpec({ name: "B", kind: "badge", label: "x", states: ["hover"] }),
    ).toThrow(/states for a badge can only use/);
  });
});

describe("checkComponent", () => {
  it("never shows a failing contrast ratio as meeting the minimum", () => {
    expect(round(4.497)).toBe(4.49);
    expect(round(4.5)).toBe(4.5);
  });

  it("passes the starter button on the default theme", () => {
    const spec = normalizeSpec({ name: "Button", kind: "button", label: "Save" });
    expect(checkComponent(spec, tokensFor())).toEqual([]);
  });

  it("flags small targets and missing names", () => {
    const spec = normalizeSpec({
      name: "Icon",
      kind: "button",
      label: "",
      icon: "only",
      sizes: ["sm"],
    });
    const rules = checkComponent(spec, tokensFor({ spacingBase: 2 })).map((f) => f.rule);
    expect(rules).toContain("target-size");
    expect(rules).toContain("accessible-name");
  });
});

describe("exports", () => {
  it("writes DTCG tokens with dimension objects", () => {
    const dtcg = exportDtcg(tokensFor()) as Record<string, Record<string, unknown>>;
    expect(dtcg.color?.primary).toMatchObject({ $type: "color", $value: { hex: "#5b5bd6" } });
    expect(dtcg.space?.["1"]).toEqual({ $type: "dimension", $value: { value: 4, unit: "px" } });
  });

  it("writes CSS variables and component rules", () => {
    expect(exportCssVariables(tokensFor())).toContain("--dt-color-primary: #5b5bd6;");
    const spec = normalizeSpec({ name: "Button", kind: "button", label: "Save" });
    const css = exportComponentCss(spec, tokensFor());
    expect(css).toContain(".dt-button");
    expect(css).toContain(":focus-visible");
  });
});

describe("workspace and gallery", () => {
  it("saves, loads and renders findings and broken files", async () => {
    const root = join(await mkdtemp(join(tmpdir(), "diatomic-ws-")), "diatomic");
    expect(await initWorkspace(root)).toBe(true);
    expect(await initWorkspace(root)).toBe(false);
    await saveTheme(root, { spacingBase: 2 });
    await writeFile(join(root, "components", "broken.json"), "{ nope", "utf8");
    const ws = await loadWorkspace(root);
    expect(ws.theme.spacingBase).toBe(2);
    expect(ws.components.find((c) => c.file.endsWith("broken.json"))?.error).toBeDefined();
    expect(ws.components.some((c) => c.findings.some((f) => f.rule === "target-size"))).toBe(true);
    const html = renderGallery(ws);
    expect(html).toContain("Icon button");
    expect(html).toContain("broken.json");
  });
});

describe("startPreview", () => {
  it("serves the gallery and pushes a reload when a component changes", async () => {
    const root = join(await mkdtemp(join(tmpdir(), "diatomic-pv-")), "diatomic");
    const server = await startPreview({ root, port: 0 });
    try {
      expect(await (await fetch(new URL("/healthz", server.url))).text()).toBe("ok");
      const events = await fetch(new URL("/events", server.url));
      const reader = events.body?.getReader();
      const decoder = new TextDecoder();
      const reload = (async () => {
        let text = "";
        while (!text.includes("data: changed")) {
          const chunk = await reader?.read();
          if (!chunk || chunk.done) break;
          text += decoder.decode(chunk.value);
        }
        return text;
      })();
      await new Promise((r) => setTimeout(r, 100));
      await saveComponent(root, { name: "Tag", kind: "badge", label: "New" });
      expect(await reload).toContain("data: changed");
      await reader?.cancel();
      expect(await (await fetch(server.url)).text()).toContain("Tag");
      const tokens = await (await fetch(new URL("/export/tokens.json", server.url))).json();
      expect(tokens).toHaveProperty("color");
    } finally {
      await server.close();
    }
  }, 10_000);

  it("stores, upserts, and clears chat history over /api/chat", async () => {
    const root = join(await mkdtemp(join(tmpdir(), "diatomic-pv-chat-")), "diatomic");
    const server = await startPreview({ root, port: 0 });
    try {
      server.pushChat({ id: "u1", role: "user", text: "Make a button", timestamp: 1 });
      server.pushChat({ id: "a1", role: "assistant", text: "Work", streaming: true, timestamp: 2 });
      server.pushChat({
        id: "a1",
        role: "assistant",
        text: "Working on it",
        streaming: false,
        timestamp: 2,
      });

      const list = (await (await fetch(new URL("/api/chat", server.url))).json()) as Array<{
        id: string;
        text: string;
        streaming?: boolean;
      }>;
      expect(list).toHaveLength(2);
      expect(list[1]).toMatchObject({ id: "a1", text: "Working on it", streaming: false });

      server.clearChat();
      const cleared = (await (await fetch(new URL("/api/chat", server.url))).json()) as unknown[];
      expect(cleared).toEqual([]);
    } finally {
      await server.close();
    }
  }, 10_000);
});

describe("focus states", () => {
  const tokens = tokensFor({ seed: "#5b5bd6" });

  it("draws a button's focus as a solid fill that stands out, with no ring", () => {
    const spec = normalizeSpec({ name: "Go", kind: "button", label: "Go", shape: "pill" });
    expect(checkComponent(spec, tokens).filter((f) => f.rule === "focus-visible")).toEqual([]);
    const css = exportComponentCss(spec, tokens);
    expect(css).toContain("border-radius: 999px");
    expect(css).not.toContain("outline: 2px");
    expect(css).toMatch(/:focus-visible \{[^}]*outline: none/);
  });

  it("keeps the focus ring on cards and inputs", () => {
    for (const kind of ["card", "input"] as const) {
      const css = exportComponentCss(normalizeSpec({ name: kind, kind, label: "X" }), tokens);
      expect(css).toMatch(/:focus-visible \{[^}]*outline: 2px solid/);
    }
  });
});

describe("spec versions", () => {
  it("fills in the current version and reads specs saved without one", () => {
    expect(normalizeSpec({ name: "A", kind: "badge", label: "New" }).specVersion).toBe(
      SPEC_VERSION,
    );
    expect(
      normalizeSpec({ specVersion: 1, name: "A", kind: "badge", label: "New" }).specVersion,
    ).toBe(SPEC_VERSION);
  });

  it("refuses a spec from a newer Diatomic, and a bad version", () => {
    expect(() =>
      normalizeSpec({ specVersion: SPEC_VERSION + 1, name: "A", kind: "badge", label: "New" }),
    ).toThrow(/newer Diatomic/);
    expect(() =>
      normalizeSpec({ specVersion: "1", name: "A", kind: "badge", label: "New" }),
    ).toThrow(/whole number/);
  });
});

describe("generated colors", () => {
  it("pass the accessibility checks for any brand color, in every kind, variant and state", () => {
    const channel = [0, 51, 102, 153, 204, 255];
    const hex = (n: number) => n.toString(16).padStart(2, "0");
    const failing: string[] = [];
    for (const kind of KINDS) {
      const spec = normalizeSpec({ name: "X", kind, label: "X" });
      for (const r of channel)
        for (const g of channel)
          for (const b of channel) {
            const seed = `#${hex(r)}${hex(g)}${hex(b)}`;
            for (const f of checkComponent(spec, tokensFor({ seed })))
              failing.push(`${seed} ${kind} ${f.instance} ${f.rule}`);
          }
    }
    expect(failing).toEqual([]);
  });

  it("falls back to a focus ring when no fill stands out from the button and the page", () => {
    const spec = normalizeSpec({ name: "Go", kind: "button", label: "Go" });
    const focus = (seed: string) =>
      resolveStyle(spec, "primary", "md", "focus", tokensFor({ seed }));
    expect(focus("#4f46e5").ring).toBeUndefined();
    expect(focus("#1e40af").ring).toBeDefined();
    expect(exportComponentCss(spec, tokensFor({ seed: "#1e40af" }))).toContain(
      "outline: 2px solid",
    );
  });
});

describe("renderInstance", () => {
  it("draws pills as exported and escapes the error message once", () => {
    const tokens = tokensFor({});
    const draw = (spec: Parameters<typeof normalizeSpec>[0], state: string) => {
      const s = normalizeSpec(spec);
      const instance = instancesOf(s, tokens).find((i) => i.state === state);
      if (!instance) throw new Error(`no ${state}`);
      return renderInstance(s, instance, tokens);
    };
    expect(draw({ name: "Tag", kind: "badge", label: "New" }, "default")).toContain(
      "border-radius:999px",
    );
    const html = draw({ name: "Q", kind: "input", label: "Q & A" }, "error");
    expect(html).toContain("Q &#38; A is required.");
    expect(html).not.toContain("&#38;#38;");
  });
});

describe("exportReact", () => {
  const tokens = tokensFor({});
  const files = (spec: Parameters<typeof normalizeSpec>[0]) =>
    exportReact(normalizeSpec(spec), tokens);

  it("writes a typed component and the stylesheet it imports", () => {
    const out = files({
      name: "Save button",
      kind: "button",
      label: "Save",
      variants: { intent: ["primary", "danger"], size: ["sm", "md"] },
    });
    expect(Object.keys(out)).toEqual(["save-button.tsx", "save-button.css"]);
    const tsx = out["save-button.tsx"] as string;
    expect(tsx).toContain("export function SaveButton(");
    expect(tsx).toContain('intent?: "primary" | "danger";');
    expect(tsx).toContain('size = "md"');
    expect(tsx).toContain('import "./save-button.css";');
    expect(out["save-button.css"]).toContain(".dt-save-button:disabled");
  });

  it("keeps any label inert, and names the component validly", () => {
    const label = 'x"} </button>{alert(1)}`${1}`';
    const out = files({ name: "2 */ odd", kind: "button", label });
    expect(Object.keys(out)[0]).toBe("2-odd.tsx");
    expect(out["2-odd.tsx"]).toContain("export function Component2Odd(");
    expect(out["2-odd.tsx"]).toContain(`children = ${JSON.stringify(label)},`);
    expect(out["2-odd.css"]?.match(/\*\//g)).toHaveLength(1);
  });

  it("names icon buttons and ties inputs to their label and message", () => {
    const icon = files({ name: "Add", kind: "button", label: "Add item", icon: "only" });
    expect(icon["add.tsx"]).toContain('"aria-label": ariaLabel = "Add item"');
    const input = files({ name: "Email", kind: "input", label: "Email" })["email.tsx"];
    expect(input).toContain("htmlFor={inputId}");
    expect(input).toContain("aria-invalid={error ? true : ariaInvalid}");
    expect(input).toContain("aria-describedby=");
  });
});
