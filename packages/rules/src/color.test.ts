import { describe, expect, it } from "vitest";
import { colorRoles, contrastRatio, mix, parseHex } from "./color.js";

describe("contrastRatio", () => {
  it("matches WCAG reference values", () => {
    expect(contrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#fff", "#fff")).toBe(1);
  });

  it("parses and mixes hex colors", () => {
    expect(parseHex("#0f0")).toEqual({ r: 0, g: 255, b: 0 });
    expect(mix("#000000", "#ffffff", 0.5)).toBe("#808080");
    expect(() => parseHex("blue")).toThrow(RangeError);
  });
});

describe("colorRoles", () => {
  for (const seed of ["#5b5bd6", "#ffd60a", "#00a86b", "#111111", "#e8e8e8"]) {
    it(`keeps every pair accessible for seed ${seed}`, () => {
      const c = colorRoles(seed);
      expect(contrastRatio(c.onPrimary, c.primary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onDanger, c.danger)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onSecondary, c.secondary)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.onSurfaceMuted, c.surface)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(c.border, c.surface)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(c.focus, c.surface)).toBeGreaterThanOrEqual(3);
    });
  }
});
