/**
 * Color rules: one seed color in, a full set of color roles out, each text and background pair
 * checked against WCAG contrast.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) throw new RangeError(`Not a hex color: ${hex}`);
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  return {
    r: Number.parseInt(h.slice(0, 2), 16),
    g: Number.parseInt(h.slice(2, 4), 16),
    b: Number.parseInt(h.slice(4, 6), 16),
  };
}

export function toHex({ r, g, b }: Rgb): string {
  const part = (n: number) =>
    Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, "0");
  return `#${part(r)}${part(g)}${part(b)}`;
}

/** WCAG 2 relative luminance. */
export function luminance(color: string): number {
  const { r, g, b } = parseHex(color);
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2 contrast ratio between two colors, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mix two colors; `amount` 0 gives `a`, 1 gives `b`. */
export function mix(a: string, b: string, amount: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  return toHex({
    r: x.r + (y.r - x.r) * amount,
    g: x.g + (y.g - x.g) * amount,
    b: x.b + (y.b - x.b) * amount,
  });
}

const WHITE = "#ffffff";
const INK = "#111318";

/** Whichever of white or near-black reads better on `background`. */
export function readableOn(background: string): string {
  return contrastRatio(WHITE, background) >= contrastRatio(INK, background) ? WHITE : INK;
}

/**
 * Darken (or lighten) `color` toward ink (or white) in small steps until text in `text` color
 * reaches `minRatio` on it. Keeps the hue; returns the original if it already passes.
 */
export function ensureContrast(color: string, against: string, minRatio: number): string {
  let current = color;
  const target = luminance(against) > 0.5 ? INK : WHITE;
  for (let i = 1; i <= 20 && contrastRatio(current, against) < minRatio; i++) {
    current = mix(color, target, i * 0.05);
  }
  return current;
}

export interface ColorRoles {
  primary: string;
  primaryHover: string;
  onPrimary: string;
  secondary: string;
  secondaryHover: string;
  onSecondary: string;
  danger: string;
  dangerHover: string;
  onDanger: string;
  surface: string;
  surfaceRaised: string;
  onSurface: string;
  onSurfaceMuted: string;
  border: string;
  focus: string;
  disabled: string;
  onDisabled: string;
}

/**
 * Color roles from one seed color. Fill colors are adjusted so their text reaches 4.5:1, the
 * input border and focus ring reach 3:1 against the surface, and muted text reaches 4.5:1.
 */
export function colorRoles(seed: string, options: { danger?: string } = {}): ColorRoles {
  const surface = WHITE;
  const onSurface = INK;
  const base = toHex(parseHex(seed));
  // Pick the text color first, then push the fill until that text passes 4.5:1.
  const fill = (color: string) => {
    const text = readableOn(color);
    const adjusted = ensureContrastFill(color, text, 4.5);
    return { fill: adjusted, text, hover: mix(adjusted, text === WHITE ? INK : WHITE, 0.12) };
  };
  const primary = fill(base);
  const danger = fill(options.danger ?? "#d92d20");
  const secondary = mix(base, surface, 0.88);
  const secondaryHover = mix(base, surface, 0.78);
  return {
    primary: primary.fill,
    primaryHover: primary.hover,
    onPrimary: primary.text,
    secondary,
    secondaryHover,
    // Against the hover fill, the darker of the two, so the text passes on both.
    onSecondary: ensureContrast(mix(base, INK, 0.55), secondaryHover, 4.5),
    danger: danger.fill,
    dangerHover: danger.hover,
    onDanger: danger.text,
    surface,
    surfaceRaised: "#f7f8fa",
    onSurface,
    onSurfaceMuted: ensureContrast("#6b7280", surface, 4.5),
    border: ensureContrast("#8a8f98", surface, 3),
    focus: ensureContrast(base, surface, 3),
    disabled: "#eceef1",
    onDisabled: "#6b7079",
  };
}

/**
 * A fill that stands out from both `fill` and `canvas` by `minRatio` (3:1 by default): a focus
 * state drawn as a solid fill instead of a ring. Moves away from the canvas, keeping the hue,
 * then all the way to black or white, then back toward the canvas, and only to a color text can sit on at 4.5:1. Undefined when there
 * is none, as for fills about 7:1 to 9:1 from a white canvas: use a ring.
 */
export function distinctFill(fill: string, canvas: string, minRatio = 3): string | undefined {
  const dark = [INK, "#000000"];
  const targets = luminance(canvas) > 0.5 ? [...dark, WHITE] : [WHITE, ...dark];
  const stands = (color: string) =>
    contrastRatio(color, fill) >= minRatio &&
    contrastRatio(color, canvas) >= minRatio &&
    contrastRatio(color, readableOn(color)) >= 4.5;
  if (stands(fill)) return fill;
  for (const target of targets) {
    for (let i = 1; i <= 20; i++) {
      const color = mix(fill, target, i * 0.05);
      if (stands(color)) return color;
    }
  }
  return undefined;
}

/** Move a fill color away from its text color until the text reaches `minRatio`. */
function ensureContrastFill(fill: string, text: string, minRatio: number): string {
  let current = fill;
  const away = text === WHITE ? INK : WHITE;
  for (let i = 1; i <= 20 && contrastRatio(text, current) < minRatio; i++) {
    current = mix(fill, away, i * 0.05);
  }
  return current;
}
