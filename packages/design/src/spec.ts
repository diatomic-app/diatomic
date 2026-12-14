/**
 * Component specs: what the model writes. A spec names a component kind, its content, and the
 * variants and states to render. It never holds raw colors or pixel sizes: those come from the
 * theme, so every component stays on the design system.
 */

import { checkEasing } from "./theme.js";

export const KINDS = ["button", "input", "card", "badge"] as const;
export const INTENTS = ["primary", "secondary", "danger", "neutral"] as const;
export const SIZES = ["sm", "md", "lg"] as const;
export const STATES = ["default", "hover", "focus", "active", "disabled", "error"] as const;
export const ICONS = ["none", "leading", "trailing", "only"] as const;
export const SHAPES = ["rounded", "pill"] as const;

export type ComponentKind = (typeof KINDS)[number];
export type Intent = (typeof INTENTS)[number];
export type Size = (typeof SIZES)[number];
export type State = (typeof STATES)[number];
export type IconPlacement = (typeof ICONS)[number];
export type Shape = (typeof SHAPES)[number];

/**
 * The component spec format's version. Stored in every saved spec as `specVersion`, so a
 * newer format never silently breaks an older workspace: bump it only with a migration in
 * SPEC_MIGRATIONS that turns version n into n + 1.
 */
export const SPEC_VERSION = 1;

/** Migrations by the version they upgrade from. Empty while there is only version 1. */
export const SPEC_MIGRATIONS: Record<
  number,
  (spec: Record<string, unknown>) => Record<string, unknown>
> = {};

/** Bring a stored spec up to SPEC_VERSION. A spec with no version is version 1. */
export function migrateSpec(input: Record<string, unknown>): Record<string, unknown> {
  const raw = input.specVersion ?? 1;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 1)
    throw new Error("Invalid component spec: specVersion must be a whole number from 1");
  if (raw > SPEC_VERSION)
    throw new Error(
      `This component spec is version ${raw}, written by a newer Diatomic (this one reads up to ${SPEC_VERSION}). Update Diatomic to open it.`,
    );
  let spec = input;
  for (let v = raw; v < SPEC_VERSION; v++) {
    const step = SPEC_MIGRATIONS[v];
    if (!step) throw new Error(`No migration for component spec version ${v}`);
    spec = step(spec);
  }
  return { ...spec, specVersion: SPEC_VERSION };
}

export interface ComponentSpec {
  /** The spec format's version, SPEC_VERSION when saved. Leave it out when writing a spec. */
  specVersion?: number;
  /** Display name, e.g. "Save button". Also gives the file name. */
  name: string;
  kind: ComponentKind;
  /** Button or badge text, input label, or card title. */
  label: string;
  /** Card body or input help text. */
  description?: string;
  /** Input placeholder. */
  placeholder?: string;
  /** Button icon placement. "only" hides the label visually and uses it as the accessible name. */
  icon?: IconPlacement;
  variants?: {
    intent?: Intent[];
    size?: Size[];
  };
  /** States to show. Default: every state the kind supports. */
  states?: State[];
  /** Button shape: rounded corners follow the theme radius, pill is fully rounded. */
  shape?: Shape;
  /** Where an imported component lives in the project, and its variant props as written there. */
  source?: ComponentSource;
  /** Per-component motion, over the theme's. */
  motion?: ComponentMotion;
}

export interface ComponentMotion {
  /** Transition time in ms. */
  duration?: number;
  /** CSS easing. */
  easing?: string;
  /** Scale while pressed, 0.8 to 1.05; 1 means no movement. Buttons default to 0.98. */
  pressScale?: number;
  /** Lift on hover in px (cards and buttons), 0 to 8. Cards default to 2. */
  hoverLift?: number;
}

export interface ComponentSource {
  /** Path relative to the project root. */
  file: string;
  /** Component name in the source, e.g. "Button". */
  component: string;
  framework?: string;
  props?: Record<string, string[]>;
}

/** Which intents, sizes and states each kind supports, and its defaults. */
export const KIND_RULES: Record<
  ComponentKind,
  { intents: readonly Intent[]; sizes: readonly Size[]; states: readonly State[] }
> = {
  button: {
    intents: INTENTS,
    sizes: SIZES,
    states: ["default", "hover", "focus", "active", "disabled"],
  },
  input: {
    intents: ["neutral"],
    sizes: SIZES,
    states: ["default", "hover", "focus", "disabled", "error"],
  },
  card: { intents: ["neutral"], sizes: SIZES, states: ["default", "hover", "focus"] },
  badge: { intents: INTENTS, sizes: ["sm", "md"], states: ["default"] },
};

/** JSON Schema for a spec, for tool definitions. */
export const COMPONENT_SPEC_SCHEMA = {
  type: "object" as const,
  description: "A component spec. Colors and sizes come from the theme; never write raw values.",
  properties: {
    specVersion: {
      type: "integer" as const,
      description: "Spec format version. Leave it out: Diatomic fills it in.",
    },
    name: { type: "string" as const, description: 'Display name, e.g. "Save button"' },
    kind: { type: "string" as const, enum: KINDS, description: "Component kind" },
    label: {
      type: "string" as const,
      description: "Button or badge text, input label, or card title",
    },
    description: { type: "string" as const, description: "Card body or input help text" },
    placeholder: { type: "string" as const, description: "Input placeholder" },
    icon: {
      type: "string" as const,
      enum: ICONS,
      description: 'Button icon placement; "only" for icon buttons',
    },
    shape: { type: "string" as const, enum: SHAPES, description: "Button shape" },
    variants: {
      type: "object" as const,
      properties: {
        intent: { type: "array" as const, items: { type: "string" as const, enum: INTENTS } },
        size: { type: "array" as const, items: { type: "string" as const, enum: SIZES } },
      },
      additionalProperties: false,
    },
    states: {
      type: "array" as const,
      items: { type: "string" as const, enum: STATES },
      description: "States to render; default is every state the kind supports",
    },
    motion: {
      type: "object" as const,
      description:
        "Fine motion control for this component, over the theme's motionDuration and motionEasing",
      properties: {
        duration: { type: "number" as const, description: "Transition time in ms, 0 to 1000" },
        easing: {
          type: "string" as const,
          description: "CSS easing: ease-out, cubic-bezier(0.2, 0, 0, 1), …",
        },
        pressScale: {
          type: "number" as const,
          description: "Scale while pressed, 0.8 to 1.05 (1 = none)",
        },
        hoverLift: { type: "number" as const, description: "Lift on hover in px, 0 to 8" },
      },
      additionalProperties: false,
    },
    source: {
      type: "object" as const,
      description:
        "Set by project_import: where the component lives in the project. Keep it when editing an imported spec.",
      properties: {
        file: { type: "string" as const },
        component: { type: "string" as const },
        framework: { type: "string" as const },
        props: {
          type: "object" as const,
          additionalProperties: { type: "array" as const, items: { type: "string" as const } },
        },
      },
      required: ["file", "component"],
      additionalProperties: false,
    },
  },
  required: ["name", "kind", "label"],
  additionalProperties: false,
};

export interface NormalizedSpec extends ComponentSpec {
  slug: string;
  icon: IconPlacement;
  shape: Shape;
  variants: { intent: Intent[]; size: Size[] };
  states: State[];
}

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "component"
  );
}

/**
 * Check a spec and fill in defaults. Throws an Error listing every problem, phrased so a model
 * can fix them.
 */
export function normalizeSpec(input: unknown): NormalizedSpec {
  const problems: string[] = [];
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("A component spec must be an object");
  }
  const spec = migrateSpec(input as Record<string, unknown>) as Partial<ComponentSpec>;
  if (typeof spec.name !== "string" || !spec.name.trim()) problems.push("name is required");
  if (!KINDS.includes(spec.kind as ComponentKind))
    problems.push(`kind must be one of ${KINDS.join(", ")}`);
  if (typeof spec.label !== "string") problems.push("label is required");
  if (problems.length > 0) throw new Error(`Invalid component spec: ${problems.join("; ")}`);

  const kind = spec.kind as ComponentKind;
  const rules = KIND_RULES[kind];
  const shape = SHAPES.includes(spec.shape as Shape) ? (spec.shape as Shape) : "rounded";
  const pick = <T extends string>(field: string, given: unknown, allowed: readonly T[]): T[] => {
    if (given === undefined) return [...allowed];
    if (!Array.isArray(given) || given.length === 0) {
      problems.push(`${field} must be a non-empty list`);
      return [];
    }
    const bad = given.filter((v) => !allowed.includes(v as T));
    if (bad.length > 0)
      problems.push(
        `${field} for a ${kind} can only use ${allowed.join(", ")} (got ${bad.join(", ")})`,
      );
    return [...new Set(given.filter((v) => allowed.includes(v as T)))] as T[];
  };
  const intent = pick("variants.intent", spec.variants?.intent, rules.intents);
  const size = pick("variants.size", spec.variants?.size, rules.sizes);
  const states = pick("states", spec.states, rules.states);
  const icon = spec.icon ?? "none";
  if (!ICONS.includes(icon)) problems.push(`icon must be one of ${ICONS.join(", ")}`);
  if (icon !== "none" && kind !== "button") problems.push("icon only applies to buttons");
  if (shape !== "rounded" && kind !== "button") problems.push("shape only applies to buttons");
  const motion = spec.motion;
  if (motion !== undefined) {
    const range = (name: string, v: unknown, lo: number, hi: number) => {
      if (v !== undefined && !(typeof v === "number" && v >= lo && v <= hi))
        problems.push(`motion.${name} must be a number from ${lo} to ${hi}`);
    };
    if (typeof motion !== "object" || motion === null) problems.push("motion must be an object");
    else {
      range("duration", motion.duration, 0, 1000);
      range("pressScale", motion.pressScale, 0.8, 1.05);
      range("hoverLift", motion.hoverLift, 0, 8);
      if (motion.easing !== undefined) {
        try {
          checkEasing(String(motion.easing));
        } catch (error) {
          problems.push(`motion.${(error as Error).message}`);
        }
      }
    }
  }
  if (problems.length > 0) throw new Error(`Invalid component spec: ${problems.join("; ")}`);

  return {
    ...(spec as ComponentSpec),
    name: (spec.name as string).trim(),
    slug: slugify(spec.name as string),
    icon,
    shape,
    variants: { intent, size },
    states,
  };
}
