/**
 * Rules are generators, not values. Each function here turns a small set of
 * parameters into a full scale, so a new brand is just a new set of inputs.
 */

/** Spacing scale from a base unit, e.g. base 4 → [0, 4, 8, 12, 16, 24, 32, 48, 64]. */
export function spacingScale(
  base: number,
  steps: readonly number[] = [0, 1, 2, 3, 4, 6, 8, 12, 16],
): number[] {
  if (!Number.isFinite(base) || base <= 0) throw new RangeError("base must be a positive number");
  return steps.map((step) => step * base);
}

/** Modular type scale: size at step n is base × ratio^n, rounded to whole pixels. */
export function typeScale(
  base: number,
  ratio: number,
  minStep = -2,
  maxStep = 5,
): Record<number, number> {
  if (!Number.isFinite(base) || base <= 0) throw new RangeError("base must be a positive number");
  if (!Number.isFinite(ratio) || ratio <= 1) throw new RangeError("ratio must be greater than 1");
  if (minStep > maxStep) throw new RangeError("minStep must not exceed maxStep");
  const scale: Record<number, number> = {};
  for (let step = minStep; step <= maxStep; step++) {
    scale[step] = Math.round(base * ratio ** step);
  }
  return scale;
}

export {
  type ColorRoles,
  colorRoles,
  contrastRatio,
  ensureContrast,
  luminance,
  mix,
  parseHex,
  type Rgb,
  readableOn,
  toHex,
} from "./color.js";
