import { describe, expect, it } from "vitest";
import { spacingScale, typeScale } from "./index.js";

describe("spacingScale", () => {
  it("multiplies the default steps by the base unit", () => {
    expect(spacingScale(4)).toEqual([0, 4, 8, 12, 16, 24, 32, 48, 64]);
  });

  it("accepts custom steps", () => {
    expect(spacingScale(8, [1, 2])).toEqual([8, 16]);
  });

  it("rejects a non-positive base", () => {
    expect(() => spacingScale(0)).toThrow(RangeError);
  });

  it("rejects a non-finite base", () => {
    expect(() => spacingScale(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => spacingScale(Number.NaN)).toThrow(RangeError);
  });
});

describe("typeScale", () => {
  it("builds a modular scale around the base size", () => {
    const scale = typeScale(16, 1.25, -1, 2);
    expect(scale).toEqual({ "-1": 13, 0: 16, 1: 20, 2: 25 });
  });

  it("rejects a ratio of 1 or less", () => {
    expect(() => typeScale(16, 1)).toThrow(RangeError);
    expect(() => typeScale(16, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  });
});
