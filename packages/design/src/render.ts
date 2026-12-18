/**
 * The renderer: spec + theme → HTML and CSS. Every visual value is resolved here from tokens, and
 * the accessibility checks read the same resolved values, so what is checked is what is drawn.
 */

import { distinctFill, readableOn } from "./rules/color.js";
import type { Intent, NormalizedSpec, Size, State } from "./spec.js";
import type { Tokens } from "./theme.js";

export interface ResolvedStyle {
  background: string;
  color: string;
  /** Border color, or "transparent". */
  border: string;
  borderWidth: number;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  paddingX: number;
  paddingY: number;
  /** Rendered height in px. */
  height: number;
  /** Rendered width in px, when fixed (icon-only buttons). */
  width?: number;
  /** Focus ring color, when the state shows one. */
  ring?: string;
  /** Background the component sits on. */
  canvas: string;
  /** Secondary text color (placeholder, help text). */
  muted?: string;
  /** Color of the error message, in the error state. */
  errorText?: string;
}

export interface Instance {
  /** e.g. "primary/md/hover". */
  id: string;
  intent: Intent;
  size: Size;
  state: State;
  style: ResolvedStyle;
}

const SIZE_STEPS: Record<Size, { font: number; padY: number; padX: number }> = {
  sm: { font: -1, padY: 1, padX: 3 },
  md: { font: 0, padY: 2, padX: 4 },
  lg: { font: 1, padY: 3, padX: 5 },
};

const ICON_SIZE: Record<Size, number> = { sm: 16, md: 18, lg: 20 };

export function instancesOf(spec: NormalizedSpec, tokens: Tokens): Instance[] {
  const out: Instance[] = [];
  for (const intent of spec.variants.intent) {
    for (const size of spec.variants.size) {
      for (const state of spec.states) {
        out.push({
          id: `${intent}/${size}/${state}`,
          intent,
          size,
          state,
          style: resolveStyle(spec, intent, size, state, tokens),
        });
      }
    }
  }
  return out;
}

export function resolveStyle(
  spec: NormalizedSpec,
  intent: Intent,
  size: Size,
  state: State,
  tokens: Tokens,
): ResolvedStyle {
  const c = tokens.color;
  const step = SIZE_STEPS[size];
  const fontSize = tokens.font[step.font] ?? tokens.theme.typeBase;
  const lineHeight = Math.round(fontSize * 1.25);
  const paddingY = tokens.space[step.padY] ?? 0;
  const paddingX = tokens.space[step.padX] ?? 0;
  // Buttons show focus as a solid fill where one stands out (below); the other kinds keep a focus ring.
  const ring = state === "focus" && spec.kind !== "button" ? c.focus : undefined;
  const base = {
    fontSize,
    lineHeight,
    paddingX,
    paddingY,
    canvas: c.surface,
    ...(ring ? { ring } : {}),
  };

  switch (spec.kind) {
    case "button": {
      const fills: Record<Intent, { bg: string; hover: string; fg: string; border: string }> = {
        primary: { bg: c.primary, hover: c.primaryHover, fg: c.onPrimary, border: "transparent" },
        secondary: {
          bg: c.secondary,
          hover: c.secondaryHover,
          fg: c.onSecondary,
          border: "transparent",
        },
        danger: { bg: c.danger, hover: c.dangerHover, fg: c.onDanger, border: "transparent" },
        neutral: { bg: c.surface, hover: c.surfaceRaised, fg: c.onSurface, border: c.border },
      };
      const f = fills[intent];
      const disabled = state === "disabled";
      const focused = state === "focus";
      const focusFill = focused ? distinctFill(f.bg, c.surface) : undefined;
      const background = disabled
        ? c.disabled
        : focused
          ? (focusFill ?? f.bg)
          : state === "hover" || state === "active"
            ? f.hover
            : f.bg;
      const color = disabled ? c.onDisabled : focusFill ? readableOn(background) : f.fg;
      const borderWidth = 1;
      const iconOnly = spec.icon === "only";
      const contentHeight = Math.max(lineHeight, spec.icon !== "none" ? ICON_SIZE[size] : 0);
      const height = contentHeight + paddingY * 2 + borderWidth * 2;
      return {
        ...base,
        background,
        color,
        border: disabled ? "transparent" : f.border,
        borderWidth,
        fontWeight: 600,
        height,
        // No fill stands out enough for some dark colors, so those get the ring.
        ...(focused && !focusFill ? { ring: c.focus } : {}),
        ...(iconOnly ? { width: height, paddingX: paddingY } : {}),
      };
    }
    case "input": {
      const error = state === "error";
      const disabled = state === "disabled";
      return {
        ...base,
        background: disabled ? c.disabled : c.surface,
        color: disabled ? c.onDisabled : c.onSurface,
        border: error
          ? c.danger
          : state === "focus"
            ? c.focus
            : state === "hover"
              ? c.onSurfaceMuted
              : c.border,
        borderWidth: 1,
        fontWeight: 400,
        paddingX: tokens.space[3] ?? 12,
        height: lineHeight + paddingY * 2 + 2,
        muted: c.onSurfaceMuted,
        ...(error ? { errorText: c.danger } : {}),
      };
    }
    case "card":
      return {
        ...base,
        background: state === "hover" ? c.surfaceRaised : c.surface,
        color: c.onSurface,
        border: c.border,
        borderWidth: 1,
        fontWeight: 400,
        paddingX: tokens.space[step.padX + 1] ?? paddingX,
        paddingY: tokens.space[step.padX] ?? paddingY,
        height: 0,
        muted: c.onSurfaceMuted,
      };
    case "badge": {
      const fills: Record<Intent, { bg: string; fg: string }> = {
        primary: { bg: c.primary, fg: c.onPrimary },
        secondary: { bg: c.secondary, fg: c.onSecondary },
        danger: { bg: c.danger, fg: c.onDanger },
        neutral: { bg: c.disabled, fg: c.onSurface },
      };
      const small = tokens.font[size === "sm" ? -2 : -1] ?? fontSize;
      const lh = Math.round(small * 1.25);
      return {
        ...base,
        background: fills[intent].bg,
        color: fills[intent].fg,
        border: "transparent",
        borderWidth: 0,
        fontSize: small,
        lineHeight: lh,
        fontWeight: 600,
        paddingX: tokens.space[2] ?? 8,
        paddingY: tokens.space[size === "sm" ? 0 : 1] ?? 2,
        height: lh + (tokens.space[size === "sm" ? 0 : 1] ?? 2) * 2,
      };
    }
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
}

const ICON_SVG = (size: number) =>
  `<svg aria-hidden="true" focusable="false" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;

/** Inline style for one instance. Used by the gallery so each cell shows exactly its state. */
export function inlineStyle(spec: NormalizedSpec, s: ResolvedStyle, tokens: Tokens): string {
  const radius = spec.kind === "badge" || spec.shape === "pill" ? 999 : tokens.radius;
  const parts = [
    `font-family:${tokens.theme.fontFamily}`,
    `font-size:${s.fontSize}px`,
    `line-height:${s.lineHeight}px`,
    `font-weight:${s.fontWeight}`,
    `color:${s.color}`,
    `background:${s.background}`,
    `border:${s.borderWidth}px solid ${s.border}`,
    `border-radius:${radius}px`,
    `padding:${s.paddingY}px ${s.paddingX}px`,
  ];
  if (s.ring) parts.push(`outline:2px solid ${s.ring}`, "outline-offset:2px");

  if (s.width) parts.push(`width:${s.width}px`, `height:${s.height}px`, "justify-content:center");
  return parts.join(";");
}

/**
 * HTML for one instance. By default its state is forced with inline styles, for the all-states
 * view and screenshots. With live set, it carries the `.dt-<slug>` class and data attributes
 * instead, so the CSS from exportComponentCss gives it real hover, focus and pressed states.
 */
export function renderInstance(
  spec: NormalizedSpec,
  instance: Instance,
  tokens: Tokens,
  options: { live?: boolean } = {},
): string {
  const s = instance.style;
  const live = options.live === true;
  const style = live
    ? `${s.width ? "justify-content:center;" : ""}--ph:${s.muted ?? "#6b7280"}`
    : inlineStyle(spec, s, tokens);
  const cls = live
    ? ` dt-${spec.slug}" data-intent="${instance.intent}" data-size="${instance.size}`
    : "";
  const label = escapeHtml(spec.label);
  const disabled = !live && instance.state === "disabled";
  switch (spec.kind) {
    case "button": {
      const icon = ICON_SVG(ICON_SIZE[instance.size]);
      const inner =
        spec.icon === "only"
          ? icon
          : spec.icon === "leading"
            ? `${icon}<span>${label}</span>`
            : spec.icon === "trailing"
              ? `<span>${label}</span>${icon}`
              : label;
      const aria = spec.icon === "only" ? ` aria-label="${label}"` : "";
      return `<button type="button" class="dt-button${cls}" style="${style};display:inline-flex;align-items:center;gap:${tokens.space[2]}px;cursor:pointer"${aria}${disabled ? " disabled" : ""}>${inner}</button>`;
    }
    case "input": {
      const id = `in-${spec.slug}-${instance.id.replaceAll("/", "-")}`;
      const error = !live && instance.state === "error";
      const help = error ? `${spec.label} is required.` : (spec.description ?? "");
      const helpColor = error ? s.errorText : s.muted;
      const placeholder = spec.placeholder ? ` placeholder="${escapeHtml(spec.placeholder)}"` : "";
      return `<div style="display:grid;gap:${tokens.space[1]}px;font-family:${tokens.theme.fontFamily};min-width:200px"><label for="${id}" style="font-size:${tokens.font[-1]}px;font-weight:600;color:${tokens.color.onSurface}">${label}</label><input id="${id}" class="dt-input${cls}" style="${style};--ph:${s.muted}"${placeholder}${disabled ? " disabled" : ""}${!live && instance.state === "error" ? ' aria-invalid="true"' : ""}>${help ? `<span style="font-size:${tokens.font[-1]}px;color:${helpColor}">${escapeHtml(help)}</span>` : ""}</div>`;
    }
    case "card":
      return `<article class="dt-card${cls}" tabindex="0" style="${style};display:grid;gap:${tokens.space[2]}px;max-width:280px"><h3 style="margin:0;font-size:${tokens.font[1]}px;line-height:1.25">${label}</h3>${spec.description ? `<p style="margin:0;color:${s.muted}">${escapeHtml(spec.description)}</p>` : ""}</article>`;
    case "badge":
      return `<span class="dt-badge${cls}" style="${style};display:inline-block">${label}</span>`;
  }
}
