/**
 * The parts of @diatomic-app/design that compute from their inputs alone: the spec format,
 * theme and tokens, renderer, accessibility checks, token export and rule engine. No file system
 * and no Vite, so they run anywhere, including Cloudflare Workers (the hosted MCP server).
 * Import "@diatomic-app/design/core".
 */

export { checkComponent, type Finding, type Rule } from "./a11y.js";
export { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
export { exportReact, reactName } from "./export-react.js";
export {
  escapeHtml,
  type Instance,
  inlineStyle,
  instancesOf,
  type ResolvedStyle,
  renderInstance,
  resolveStyle,
} from "./render.js";
export * from "./rules/index.js";
export {
  COMPONENT_SPEC_SCHEMA,
  type ComponentKind,
  type ComponentSpec,
  INTENTS,
  type Intent,
  KIND_RULES,
  KINDS,
  migrateSpec,
  type NormalizedSpec,
  normalizeSpec,
  SIZES,
  type Size,
  SPEC_VERSION,
  STATES,
  type State,
  slugify,
} from "./spec.js";
export {
  DEFAULT_THEME,
  resolveTheme,
  THEME_SCHEMA,
  type Theme,
  type Tokens,
  tokensFor,
} from "./theme.js";
export {
  combineRules,
  normalizeRuleSet,
  type RuleSet,
  type Thresholds,
  WCAG_AA,
} from "./thresholds.js";
