export { checkComponent, type Finding, type Rule } from "./a11y.js";
export {
  BRAND_CATEGORIES,
  BRAND_JSON_FILE,
  BRAND_MD_FILE,
  BRAND_SOURCES,
  type BrandCategory,
  type BrandExample,
  type BrandGuidelines,
  type BrandRule,
  type BrandRuleSource,
  type BrandSourceRef,
  type BrandStudyInput,
  type BrandStudyResult,
  checkBrandCompliance,
  describeBrand,
  inferBrand,
  loadBrand,
  mergeBrand,
  normalizeBrand,
  renderBrandMarkdown,
  saveBrand,
  studyBrandSource,
} from "./brand.js";
export { changeSource, describeEdits, type SourceChange, type SourceEdit } from "./change.js";
export {
  describeContext,
  type ProjectContext,
  type ProjectDoc,
  type ProjectPage,
  pageOf,
  scanContext,
} from "./context.js";
export {
  type DataNeeds,
  type DataSource,
  describeDataNeeds,
  inferDataNeeds,
  type PropNeed,
  type Usage,
} from "./data-needs.js";
export {
  type ComponentExample,
  type ExampleSet,
  loadExamples,
  normalizeExamples,
  saveExamples,
} from "./examples.js";
export { exportComponentCss, exportCssVariables, exportDtcg } from "./export.js";
export { exportReact, reactName } from "./export-react.js";
export {
  ADAPTERS,
  detectFrameworks,
  FRAMEWORKS,
  type Framework,
  type FrameworkAdapter,
  frameworkDetector,
} from "./frameworks.js";
export { renderGallery } from "./gallery.js";
export {
  describeScan,
  type FoundComponent,
  type FoundToken,
  type ProjectScan,
  parseColor,
  parseLength,
  scanProject,
  type TokenKind,
} from "./infer.js";
export { installed, PREVIEW_FILES, previewFile, unsupported } from "./live/build.js";
export { type BundleOptions, bundleComponent, type ComponentBundle } from "./live/bundle.js";
export { frameDocument } from "./live/frame-document.js";
export { projectViteExtras } from "./live/project-config.js";
export {
  describeMocksReport,
  type GenerateMocksOptions,
  type GenerateMocksReport,
  generateMocks,
  type MockResult,
} from "./mocks.js";
export {
  type AgentChatMessage,
  type AgentChoice,
  type AgentChoices,
  type AgentMode,
  type AgentPicker,
  type AgentPrompt,
  type AgentSelection,
  type AgentStatus,
  type PreviewOptions,
  type PreviewServer,
  startPreview,
} from "./preview.js";
export {
  escapeHtml,
  type Instance,
  inlineStyle,
  instancesOf,
  type ResolvedStyle,
  renderInstance,
  resolveStyle,
} from "./render.js";
export {
  combineRules,
  type LoadedRules,
  loadRules,
  normalizeRuleSet,
  RULES_DIR,
  type RuleSet,
  type Thresholds,
  WCAG_AA,
} from "./rule-sets.js";
export * from "./rules/index.js";
export {
  COMPONENT_SPEC_SCHEMA,
  type ComponentKind,
  type ComponentSource,
  type ComponentSpec,
  type IconPlacement,
  INTENTS,
  type Intent,
  KIND_RULES,
  KINDS,
  migrateSpec,
  type NormalizedSpec,
  normalizeSpec,
  SIZES,
  type Size,
  SPEC_MIGRATIONS,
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
  ARRANGEMENTS,
  addComment,
  addDrawing,
  addSelection,
  type CanvasDrawing,
  type CanvasStroke,
  type Comment,
  clearDrawings,
  clearSelections,
  flagPrototype,
  formatDrawingsContext,
  formatSelectionsContext,
  type ImportResult,
  importProject,
  initWorkspace,
  type Layout,
  type LoadedComponent,
  loadComments,
  loadDrawings,
  loadLayout,
  loadPrototypes,
  loadSelections,
  loadWorkspace,
  matchPrototype,
  normalizeLayout,
  type PrototypeEntry,
  removeDrawing,
  removeSelection,
  type SelectedElement,
  STARTER_COMPONENTS,
  saveComponent,
  saveLayout,
  saveTheme,
  setupWorkspace,
  unflagPrototype,
  updateComment,
  WORKSPACE_DIR,
  type Workspace,
  workspaceRoot,
} from "./workspace.js";
