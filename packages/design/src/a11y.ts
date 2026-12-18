/**
 * Accessibility checks, run on the same resolved styles the renderer draws. Thresholds follow
 * WCAG 2.2: 4.5:1 text contrast (3:1 for large text), 3:1 for UI boundaries and focus
 * indicators, 24×24 px minimum targets, a visible focus state, and an accessible name.
 */

import { type Instance, instancesOf } from "./render.js";
import { contrastRatio } from "./rules/index.js";
import type { NormalizedSpec } from "./spec.js";
import type { Tokens } from "./theme.js";
import { type Thresholds, WCAG_AA } from "./thresholds.js";

export type Rule =
  | "text-contrast"
  | "ui-contrast"
  | "focus-visible"
  | "target-size"
  | "accessible-name"
  | "brand-guideline";

export interface Finding {
  component: string;
  /** Instance id such as "primary/sm/default", or "*" for the whole component. */
  instance: string;
  rule: Rule;
  severity: "error" | "warning";
  message: string;
  actual?: number;
  required?: number;
}

// Rounded down, so a ratio just under the minimum never reads as meeting it (4.497 is 4.49, not 4.5).
export const round = (n: number) => Math.floor(n * 100) / 100;

function isLargeText(fontSize: number, weight: number): boolean {
  return fontSize >= 24 || (fontSize >= 18.66 && weight >= 700);
}

/**
 * Check a component in every variant and state. `rules` raises the thresholds above WCAG AA,
 * from the workspace's rule sets (diatomic/rules/).
 */
export function checkComponent(
  spec: NormalizedSpec,
  tokens: Tokens,
  rules: Thresholds = WCAG_AA,
): Finding[] {
  const findings: Finding[] = [];
  const add = (
    instance: string,
    rule: Rule,
    message: string,
    actual?: number,
    required?: number,
    severity: Finding["severity"] = "error",
  ) =>
    findings.push({
      component: spec.slug,
      instance,
      rule,
      severity,
      message,
      ...(actual === undefined ? {} : { actual: round(actual) }),
      ...(required === undefined ? {} : { required }),
    });

  const interactive = spec.kind === "button" || spec.kind === "input";
  if (interactive && !spec.label.trim()) {
    add("*", "accessible-name", `A ${spec.kind} needs a label so screen readers can name it.`);
  }
  if ((interactive || spec.kind === "card") && !spec.states.includes("focus")) {
    add(
      "*",
      "focus-visible",
      "Show the focus state, so keyboard users can see where they are.",
      undefined,
      undefined,
      rules.requireFocusState ? "error" : "warning",
    );
  }

  const instances = instancesOf(spec, tokens);
  for (const inst of instances) checkInstance(spec, inst, add, rules);
  // Focus drawn as a fill: it must stand out from the resting fill and from the canvas.
  for (const inst of instances) {
    if (inst.state !== "focus" || inst.style.ring) continue;
    const rest = instances.find(
      (i) => i.intent === inst.intent && i.size === inst.size && i.state === "default",
    );
    const fill = inst.style.background;
    const ratio = Math.min(
      contrastRatio(fill, inst.style.canvas),
      rest ? contrastRatio(fill, rest.style.background) : Number.POSITIVE_INFINITY,
    );
    if (ratio < rules.uiContrast)
      add(
        inst.id,
        "focus-visible",
        `Focus fill contrast is ${round(ratio)}:1 against the resting state or canvas; it needs ${rules.uiContrast}:1.`,
        ratio,
        rules.uiContrast,
      );
  }
  return findings;
}

function checkInstance(
  spec: NormalizedSpec,
  inst: Instance,
  add: (instance: string, rule: Rule, message: string, actual?: number, required?: number) => void,
  rules: Thresholds,
): void {
  const text = rules.textContrast;
  const ui = rules.uiContrast;
  const s = inst.style;
  // WCAG exempts disabled controls from contrast requirements.
  if (inst.state !== "disabled") {
    const needed = isLargeText(s.fontSize, s.fontWeight) ? rules.largeTextContrast : text;
    const textOn = spec.kind === "card" ? s.background : s.background;
    if (!(spec.kind === "button" && spec.icon === "only")) {
      const ratio = contrastRatio(s.color, textOn);
      if (ratio < needed)
        add(
          inst.id,
          "text-contrast",
          `Text contrast is ${round(ratio)}:1; it needs ${needed}:1.`,
          ratio,
          needed,
        );
    } else {
      const ratio = contrastRatio(s.color, textOn);
      if (ratio < ui)
        add(
          inst.id,
          "ui-contrast",
          `Icon contrast is ${round(ratio)}:1; it needs ${ui}:1.`,
          ratio,
          ui,
        );
    }
    if (s.muted && (spec.placeholder || spec.description)) {
      const ratio = contrastRatio(s.muted, s.background);
      if (ratio < text)
        add(
          inst.id,
          "text-contrast",
          `Secondary text contrast is ${round(ratio)}:1; it needs ${text}:1.`,
          ratio,
          text,
        );
    }
    if (s.errorText) {
      const ratio = contrastRatio(s.errorText, s.canvas);
      if (ratio < text)
        add(
          inst.id,
          "text-contrast",
          `Error text contrast is ${round(ratio)}:1; it needs ${text}:1.`,
          ratio,
          text,
        );
    }
    if (spec.kind === "input" && s.border !== "transparent") {
      const ratio = contrastRatio(s.border, s.canvas);
      if (ratio < ui)
        add(
          inst.id,
          "ui-contrast",
          `Input border contrast is ${round(ratio)}:1; it needs ${ui}:1.`,
          ratio,
          ui,
        );
    }
  }
  if (inst.state === "focus" && s.ring) {
    const ratio = contrastRatio(s.ring, s.canvas);
    if (ratio < ui)
      add(
        inst.id,
        "focus-visible",
        `Focus ring contrast is ${round(ratio)}:1; it needs ${ui}:1.`,
        ratio,
        ui,
      );
  }
  if (spec.kind === "button" || spec.kind === "input") {
    const small = Math.min(s.height, s.width ?? Number.POSITIVE_INFINITY);
    const min = rules.targetSize;
    if (small < min)
      add(
        inst.id,
        "target-size",
        `Target is ${small}px; it needs at least ${min}×${min}px.`,
        small,
        min,
      );
  }
}
