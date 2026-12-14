import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkComponent } from "./a11y.js";
import { combineRules, loadRules, normalizeRuleSet, WCAG_AA } from "./rule-sets.js";
import { normalizeSpec } from "./spec.js";
import { tokensFor } from "./theme.js";
import { loadWorkspace } from "./workspace.js";

describe("rule sets", () => {
  it("accepts stricter thresholds and combines the strictest", () => {
    const aaa = normalizeRuleSet({ version: 1, name: "AAA text", rules: { textContrast: 7 } });
    const touch = normalizeRuleSet({
      version: 1,
      name: "Touch",
      rules: { targetSize: 44, textContrast: 5, requireFocusState: true },
    });
    expect(combineRules([aaa, touch])).toEqual({
      ...WCAG_AA,
      textContrast: 7,
      targetSize: 44,
      requireFocusState: true,
    });
  });

  it("refuses looser thresholds, unknown rules and anything but data", () => {
    expect(() => normalizeRuleSet({ version: 1, name: "Lax", rules: { textContrast: 3 } })).toThrow(
      /stricter than WCAG AA, not looser/,
    );
    expect(() => normalizeRuleSet({ version: 1, name: "X", rules: { colour: 1 } })).toThrow(
      /unknown rule colour/,
    );
    expect(() =>
      normalizeRuleSet({ version: 1, name: "X", rules: {}, script: "./run.js" }),
    ).toThrow(/unknown field script/);
    expect(() => normalizeRuleSet({ version: 2, name: "X", rules: {} })).toThrow(
      /version must be 1/,
    );
  });

  it("raises the component checks' thresholds", () => {
    const spec = normalizeSpec({ name: "Save", kind: "button", label: "Save" });
    const tokens = tokensFor({});
    const strict = combineRules([
      normalizeRuleSet({ version: 1, name: "Touch", rules: { targetSize: 96 } }),
    ]);
    expect(checkComponent(spec, tokens).some((f) => f.rule === "target-size")).toBe(false);
    const findings = checkComponent(spec, tokens, strict).filter((f) => f.rule === "target-size");
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0]?.required).toBe(96);
  });

  it("loads diatomic/rules/ and reports broken files without failing", async () => {
    const root = await mkdtemp(join(tmpdir(), "diatomic-rules-"));
    await mkdir(join(root, "rules"));
    await writeFile(
      join(root, "rules", "acme.json"),
      JSON.stringify({ version: 1, name: "Acme", rules: { uiContrast: 4.5 } }),
    );
    await writeFile(join(root, "rules", "broken.json"), "{");
    const rules = await loadRules(root);
    expect(rules.sets.map((s) => s.name)).toEqual(["Acme"]);
    expect(rules.thresholds.uiContrast).toBe(4.5);
    expect(rules.errors).toHaveLength(1);
    const ws = await loadWorkspace(root);
    expect(ws.rules.thresholds.uiContrast).toBe(4.5);
    expect(ws.fileErrors.join()).toMatch(/rules\/broken.json/);
  });
});
