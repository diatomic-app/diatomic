import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkBrandCompliance,
  inferBrand,
  loadBrand,
  normalizeBrand,
  renderBrandMarkdown,
  saveBrand,
  studyBrandSource,
} from "./brand.js";
import { normalizeSpec } from "./spec.js";
import { tokensFor } from "./theme.js";
import { initWorkspace, loadWorkspace } from "./workspace.js";

async function tempProject(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "diatomic-brand-"));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), content, "utf8");
  }
  return root;
}

describe("brand guidelines", () => {
  it("infers structured guidelines with labeled sources from a project's tokens", async () => {
    const root = await tempProject({
      "src/styles.css": `:root {
        --primary: #0f766e;
        --radius: 6px;
        --font-sans: "Inter", sans-serif;
      }`,
      "src/components/Button.tsx": `export function Button({ children }: { children?: string }) { return <button>{children}</button>; }`,
    });
    const guidelines = await inferBrand(root, { name: "Acme" });
    expect(guidelines.name).toBe("Acme");
    expect(guidelines.rules.length).toBeGreaterThanOrEqual(6);
    const colorRule = guidelines.rules.find((r) => r.category === "color");
    expect(colorRule?.source).toBe("inferred");
    expect(colorRule?.tokens?.seed).toBe("#0f766e");
    expect(colorRule?.intent.length).toBeGreaterThan(10);
    expect(colorRule?.do.description).toBeTruthy();
    expect(colorRule?.dont.description).toBeTruthy();
    // Thin areas like accessibility & voice are explicitly labeled as recommended.
    const a11yRule = guidelines.rules.find((r) => r.category === "accessibility");
    expect(a11yRule?.source).toBe("recommended");
    const voiceRule = guidelines.rules.find((r) => r.category === "voice");
    expect(voiceRule?.source).toBe("recommended");
  });

  it("studies a guideline document, extracts tokens, cites sources, and flags gaps", async () => {
    const doc = `# Northstar Brand Guidelines

Primary brand color: #2563eb for primary actions.
Secondary accent: #10b981.
Typography: Inter, body size 16px.
Corner radius: 8px across buttons and inputs.

Voice & Tone: Write short, helpful sentences.
Do: Use clear verb-first labels on buttons.
Don't: Never use vague labels like Submit or OK.
`;
    const result = await studyBrandSource({ text: doc });
    expect(result.guidelines.name).toBe("Northstar");
    expect(result.suggestedTheme.seed).toBe("#2563eb");
    expect(result.suggestedTheme.radius).toBe(8);
    expect(result.suggestedTheme.typeBase).toBe(16);
    expect(result.extractedFonts).toContain("Inter");
    expect(result.extractedColors.map((c) => c.hex)).toContain("#2563eb");
    expect(result.guidelines.rules.some((r) => r.source === "document")).toBe(true);
    // Gaps (e.g. motion, accessibility) are reported and filled with recommended rules.
    expect(result.gaps).toContain("accessibility");
    expect(result.gaps).toContain("motion");
    expect(
      result.guidelines.rules.some(
        (r) => r.category === "accessibility" && r.source === "recommended",
      ),
    ).toBe(true);
  });

  it("saves both diatomic/brand.json and diatomic/brand.md and loads them in workspace", async () => {
    const root = join(await mkdtemp(join(tmpdir(), "diatomic-brand-ws-")), "diatomic");
    await initWorkspace(root);
    const studied = await studyBrandSource({
      text: "# Demo\nPrimary brand colour: #4f46e5.\nRadius: 10px.\nFont: Geist.",
    });
    const saved = await saveBrand(root, studied.guidelines);
    const loaded = await loadBrand(root);
    expect(loaded?.name).toBe("Demo");
    expect(loaded?.rules.length).toBe(studied.guidelines.rules.length);

    const md = await readFile(saved.mdPath, "utf8");
    expect(md).toContain("# Demo — Brand Guidelines");
    expect(md).toContain("`From document`");
    expect(md).toContain("`Recommended`");
    expect(md).toContain("- **Why:**");
    expect(md).toContain("- **Do:**");
    expect(md).toContain("- **Don't:**");

    const ws = await loadWorkspace(root);
    expect(ws.brand?.name).toBe("Demo");
  });

  it("warns in checkBrandCompliance when component motion or theme conflicts with brand guidelines", () => {
    const brand = normalizeBrand({
      name: "Strict",
      rules: [
        {
          category: "motion",
          title: "Snappy motion",
          rule: "Keep transitions at 120ms.",
          intent: "Fast feedback.",
          source: "document",
          tokens: { motionDuration: 120 },
          do: { label: "120ms", description: "Fast" },
          dont: { label: "600ms", description: "Slow" },
        },
        {
          category: "color",
          title: "Brand blue",
          rule: "Use #2563eb.",
          intent: "Recognition.",
          source: "document",
          tokens: { seed: "#2563eb" },
          do: { label: "Blue", description: "Use #2563eb" },
          dont: { label: "Red", description: "Don't use red" },
        },
      ],
    });
    const spec = normalizeSpec({
      name: "Slow Button",
      kind: "button",
      label: "Save",
      motion: { duration: 500 },
    });
    const tokens = tokensFor({ seed: "#dc2626" });
    const findings = checkBrandCompliance(spec, tokens, brand);
    expect(findings.every((f) => f.severity === "warning" && f.rule === "brand-guideline")).toBe(
      true,
    );
    expect(findings).toHaveLength(2);
    expect(renderBrandMarkdown(brand)).toContain("Snappy motion");
  });
});
