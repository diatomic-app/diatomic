import { expect, it } from "vitest";
import { scaleFor } from "./screenshot.js";

it("keeps pictures sharp when small, and under about 1,500 image tokens", () => {
  expect(scaleFor(760, 100)).toBe(2);
  expect(scaleFor(760, 1500)).toBe(1);
  expect(scaleFor(1280, 800)).toBeCloseTo(1.05);
  for (const height of [48, 300, 400, 800, 1200, 1500]) {
    const scale = scaleFor(760, height);
    const tokens = Math.ceil((760 * scale) / 28) * Math.ceil((height * scale) / 28);
    expect(tokens).toBeLessThan(1600);
  }
});
