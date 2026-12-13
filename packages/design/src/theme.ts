import { type ColorRoles, colorRoles, spacingScale, typeScale } from "@diatomic-app/rules";

/** The handful of parameters a whole design system is generated from. */
export interface Theme {
  /** Brand color, e.g. "#5b5bd6". */
  seed: string;
  /** Spacing unit in px. */
  spacingBase: number;
  /** Body text size in px. */
  typeBase: number;
  /** Type scale ratio, above 1. */
  typeRatio: number;
  /** Corner radius in px. */
  radius: number;
  fontFamily: string;
  /** How long hover, press and focus changes take, in ms. 0 turns motion off. */
  motionDuration: number;
  /** CSS easing for those changes: a keyword or cubic-bezier(…). */
  motionEasing: string;
}

/** Easing presets offered in the inspector. Any cubic-bezier() is accepted too. */
export const EASINGS: Record<string, string> = {
  standard: "cubic-bezier(0.2, 0, 0, 1)",
  "ease-out": "cubic-bezier(0, 0, 0.2, 1)",
  "ease-in-out": "cubic-bezier(0.4, 0, 0.2, 1)",
  emphasized: "cubic-bezier(0.3, 0, 0, 1.3)",
  linear: "linear",
};

const EASING_RE =
  /^(linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|cubic-bezier\(\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*,\s*-?[\d.]+\s*\))$/;

/** Check an easing value; throws a readable error for anything else. */
export function checkEasing(value: string): string {
  const v = value.trim();
  if (!EASING_RE.test(v))
    throw new RangeError(
      "easing must be linear, ease, ease-in, ease-out, ease-in-out or cubic-bezier(x1, y1, x2, y2)",
    );
  return v;
}

export const DEFAULT_THEME: Theme = {
  seed: "#5b5bd6",
  spacingBase: 4,
  typeBase: 16,
  typeRatio: 1.2,
  radius: 8,
  fontFamily: "ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif",
  motionDuration: 150,
  motionEasing: "cubic-bezier(0.2, 0, 0, 1)",
};

export const THEME_SCHEMA = {
  type: "object" as const,
  properties: {
    seed: { type: "string" as const, description: 'Brand color as hex, e.g. "#5b5bd6"' },
    spacingBase: { type: "number" as const, description: "Spacing unit in px, e.g. 4" },
    typeBase: { type: "number" as const, description: "Body text size in px, e.g. 16" },
    typeRatio: { type: "number" as const, description: "Type scale ratio above 1, e.g. 1.2" },
    radius: { type: "number" as const, description: "Corner radius in px, e.g. 8" },
    fontFamily: { type: "string" as const, description: "CSS font-family stack" },
    motionDuration: {
      type: "number" as const,
      description: "Hover, press and focus transition time in ms, 0 to 1000; 0 turns motion off",
    },
    motionEasing: {
      type: "string" as const,
      description: "CSS easing, e.g. ease-out or cubic-bezier(0.2, 0, 0, 1)",
    },
  },
  additionalProperties: false,
};

export interface Tokens {
  theme: Theme;
  color: ColorRoles;
  /** Spacing steps: index 0..8 → 0, 1, 2, 3, 4, 6, 8, 12, 16 × base. */
  space: number[];
  /** Font sizes by step, -2..5. */
  font: Record<number, number>;
  radius: number;
}

export function resolveTheme(partial: Partial<Theme> = {}): Theme {
  const theme = { ...DEFAULT_THEME, ...partial };
  // Throws on bad input, with a readable message.
  colorRoles(theme.seed);
  if (!(theme.radius >= 0)) throw new RangeError("radius must be 0 or more");
  // Font stacks go into style attributes and <style> blocks: use single quotes, and refuse
  // anything that could end the declaration or the markup.
  if (/[<>{};\\]/.test(theme.fontFamily))
    throw new RangeError("fontFamily may only hold font names, quotes and commas");
  theme.fontFamily = theme.fontFamily.replace(/"/g, "'");
  if (!(theme.motionDuration >= 0 && theme.motionDuration <= 1000))
    throw new RangeError("motionDuration must be 0 to 1000 ms");
  theme.motionDuration = Math.round(theme.motionDuration);
  theme.motionEasing = checkEasing(theme.motionEasing);
  return theme;
}

export function tokensFor(partial: Partial<Theme> = {}): Tokens {
  const theme = resolveTheme(partial);
  return {
    theme,
    color: colorRoles(theme.seed),
    space: spacingScale(theme.spacingBase),
    font: typeScale(theme.typeBase, theme.typeRatio),
    radius: theme.radius,
  };
}
