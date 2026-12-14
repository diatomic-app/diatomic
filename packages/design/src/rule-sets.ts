/** Loading rule sets from diatomic/rules/. The format and its checks are in thresholds.ts. */

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { combineRules, normalizeRuleSet, type RuleSet, type Thresholds } from "./thresholds.js";

export {
  combineRules,
  normalizeRuleSet,
  type RuleSet,
  type Thresholds,
  WCAG_AA,
} from "./thresholds.js";

export const RULES_DIR = "rules";

export interface LoadedRules {
  /** The strictest of every rule set, over WCAG AA. */
  thresholds: Thresholds;
  /** The rule sets that loaded, by name. */
  sets: RuleSet[];
  /** Files in diatomic/rules/ that couldn't be used, with why. */
  errors: string[];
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
