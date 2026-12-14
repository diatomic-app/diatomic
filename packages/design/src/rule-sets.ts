/**
 * Rule sets: a team's own accessibility and design thresholds, kept as JSON in
 * diatomic/rules/*.json. They are Diatomic's first extension type and, like every extension
 * that ships first, they are data, not code: a rule set can't run anything, read files or reach
 * the network, so it needs no sandbox (see docs/extensions.md).
 *
 * A rule set can only make checks stricter than WCAG 2.2 AA, never looser, so a shared rule set
 * can't quietly switch accessibility checks off.
 */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** The thresholds the checks use. The defaults are WCAG 2.2 AA. */
export interface Thresholds {
  /** Minimum contrast for normal text. */
  textContrast: number;
  /** Minimum contrast for large text (24px, or 18.66px bold). */
  largeTextContrast: number;
  /** Minimum contrast for UI parts: icons, input borders, focus indicators. */
  uiContrast: number;
  /** Minimum target size in px, for buttons and inputs. */
  targetSize: number;
  /** A missing focus state is an error instead of a warning. */
  requireFocusState: boolean;
}

export const WCAG_AA: Thresholds = {
  textContrast: 4.5,
  largeTextContrast: 3,
  uiContrast: 3,
  targetSize: 24,
  requireFocusState: false,
};

export interface RuleSet {
  /** Format version of the rule set file. */
  version: 1;
  name: string;
  description?: string;
  rules: Partial<Thresholds>;
}

export interface LoadedRules {
  /** The strictest of every rule set, over WCAG AA. */
  thresholds: Thresholds;
  /** The rule sets that loaded, by name. */
  sets: RuleSet[];
  /** Files in diatomic/rules/ that couldn't be used, with why. */
  errors: string[];
}

export const RULES_DIR = "rules";

const LIMITS: Record<Exclude<keyof Thresholds, "requireFocusState">, [number, number]> = {
  textContrast: [WCAG_AA.textContrast, 21],
  largeTextContrast: [WCAG_AA.largeTextContrast, 21],
  uiContrast: [WCAG_AA.uiContrast, 21],
  targetSize: [WCAG_AA.targetSize, 96],
};
const TOP_LEVEL = new Set(["$schema", "version", "name", "description", "rules"]);

/** Check a rule set. Throws listing every problem. */
export function normalizeRuleSet(input: unknown): RuleSet {
  if (typeof input !== "object" || input === null || Array.isArray(input))
    throw new Error("A rule set must be an object with version, name and rules");
  const raw = input as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(raw))
    if (!TOP_LEVEL.has(key)) problems.push(`unknown field ${key}`);
  if (raw.version !== 1) problems.push("version must be 1");
  const name = typeof raw.name === "string" ? raw.name.trim().slice(0, 60) : "";
  if (!name) problems.push("name is required");
  const rulesIn = raw.rules;
  const rules: Partial<Thresholds> = {};
  if (typeof rulesIn !== "object" || rulesIn === null || Array.isArray(rulesIn))
    problems.push("rules must be an object");
  else
    for (const [key, value] of Object.entries(rulesIn)) {
      if (key === "requireFocusState") {
        if (typeof value !== "boolean")
          problems.push("rules.requireFocusState must be true or false");
        else rules.requireFocusState = value;
        continue;
      }
      const limit = LIMITS[key as keyof typeof LIMITS];
      if (!limit) {
        problems.push(
          `unknown rule ${key} (known: ${[...Object.keys(LIMITS), "requireFocusState"].join(", ")})`,
        );
        continue;
      }
      if (
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value < limit[0] ||
        value > limit[1]
      )
        problems.push(
          `rules.${key} must be a number from ${limit[0]} to ${limit[1]}: a rule set can make checks stricter than WCAG AA, not looser`,
        );
      else rules[key as keyof typeof LIMITS] = value;
    }
  if (problems.length) throw new Error(`Invalid rule set: ${problems.join("; ")}`);
  return {
    version: 1,
    name,
    ...(typeof raw.description === "string" ? { description: raw.description.slice(0, 300) } : {}),
    rules,
  };
}

/** The strictest thresholds of WCAG AA and every rule set. */
export function combineRules(sets: RuleSet[]): Thresholds {
  const out = { ...WCAG_AA };
  for (const set of sets)
    for (const [key, value] of Object.entries(set.rules) as Array<
      [keyof Thresholds, number | boolean]
    >) {
      if (key === "requireFocusState") out.requireFocusState ||= value === true;
      else out[key] = Math.max(out[key], value as number);
    }
  return out;
}

/** Every rule set in the workspace's rules/ folder. A broken file is reported, not fatal. */
export async function loadRules(root: string): Promise<LoadedRules> {
  const dir = join(root, RULES_DIR);
  const names = (await readdir(dir).catch(() => [] as string[]))
    .filter((n) => n.endsWith(".json"))
    .sort();
  const sets: RuleSet[] = [];
  const errors: string[] = [];
  for (const name of names) {
    try {
      sets.push(normalizeRuleSet(JSON.parse(await readFile(join(dir, name), "utf8"))));
    } catch (error) {
      errors.push(`rules/${name}: ${(error as Error).message}`);
    }
  }
  return { thresholds: combineRules(sets), sets, errors };
}
