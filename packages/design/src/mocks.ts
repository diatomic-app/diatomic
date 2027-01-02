/**
 * Batch mock generation for repos without Storybook: scans project components/pages, pulls mock
 * data from test/spec files and Diatomic workspace specs first (then app usages and smart defaults),
 * and writes starter examples into `diatomic/examples/*.json`.
 */

import { scanContext } from "./context.js";
import { inferDataNeeds } from "./data-needs.js";
import { loadExamples, saveExamples } from "./examples.js";
import { scanProject } from "./infer.js";
import { indexLive } from "./live/build.js";
import { findComponent } from "./live/bundle.js";

export interface GenerateMocksOptions {
  /** Generate or regenerate mocks for a single component/page (name, file, slug, or route). */
  component?: string;
  /** Regenerate and overwrite existing saved examples. Default: false. */
  overwrite?: boolean;
  /** Preview what would be generated without writing any files. Default: false. */
  dryRun?: boolean;
}

export interface MockResult {
  file: string;
  component: string;
  slug: string;
  source: string;
  examples: number;
  path?: string;
}

export interface GenerateMocksReport {
  generated: MockResult[];
  skipped: { file: string; component: string; reason: string }[];
  failed: { file: string; component: string; error: string }[];
}

/** Generate starter mock examples in `diatomic/examples/` for components that need data or overlays. */
export async function generateMocks(
  projectRoot: string,
  workspaceRoot: string,
  options: GenerateMocksOptions = {},
): Promise<GenerateMocksReport> {
  const [scan, context, existing] = await Promise.all([
    scanProject(projectRoot),
    scanContext(projectRoot),
    loadExamples(workspaceRoot),
  ]);
  const build = await indexLive(scan, { pages: context.pages, examples: existing });
  const targets = options.component
    ? (() => {
        const found = findComponent(build.components, options.component);
        if (!found) {
          throw new Error(`No component "${options.component}" found in ${projectRoot}.`);
        }
        return [found];
      })()
    : build.components;

  const report: GenerateMocksReport = { generated: [], skipped: [], failed: [] };

  for (const c of targets) {
    if (c.error) {
      report.skipped.push({ file: c.file, component: c.name, reason: c.error });
      continue;
    }
    if (!options.component && c.stories) {
      report.skipped.push({ file: c.file, component: c.name, reason: "has Storybook stories" });
      continue;
    }
    const hasSaved = existing.some(
      (s) => s.file === c.file && (s.component ?? undefined) === (c.route ? undefined : c.name),
    );
    if (hasSaved && !options.overwrite) {
      report.skipped.push({
        file: c.file,
        component: c.name,
        reason: "already has saved examples",
      });
      continue;
    }

    try {
      const needs = await inferDataNeeds(projectRoot, c.file, {
        ...(c.route ? {} : { component: c.name }),
        workspace: workspaceRoot,
      });
      const hasContent =
        needs.isOverlay ||
        needs.props.length > 0 ||
        needs.params.length > 0 ||
        needs.query.length > 0 ||
        needs.mockSource === "test-spec" ||
        needs.mockSource === "diatomic-spec";
      if (!needs.drafts.length || (!options.component && !hasContent)) {
        report.skipped.push({
          file: c.file,
          component: c.name,
          reason: "renders without mock data",
        });
        continue;
      }

      if (options.dryRun) {
        report.generated.push({
          file: c.file,
          component: c.name,
          slug: c.slug,
          source: needs.mockSource,
          examples: needs.drafts.length,
        });
        continue;
      }

      const saved = await saveExamples(workspaceRoot, {
        file: c.file,
        ...(c.route ? {} : { component: c.name }),
        examples: needs.drafts,
      });
      report.generated.push({
        file: c.file,
        component: c.name,
        slug: c.slug,
        source: needs.mockSource,
        examples: saved.set.examples.length,
        path: saved.path,
      });
    } catch (error) {
      report.failed.push({
        file: c.file,
        component: c.name,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return report;
}

/** Readable summary of a mock generation run for CLI and agent tool output. */
export function describeMocksReport(report: GenerateMocksReport, dryRun = false): string {
  const lines: string[] = [];
  const verb = dryRun ? "Would generate" : "Generated";
  lines.push(
    `${verb} mocks for ${report.generated.length} component${report.generated.length === 1 ? "" : "s"} (${report.skipped.length} skipped, ${report.failed.length} failed).`,
  );
  for (const g of report.generated) {
    lines.push(
      `- ${g.component} (${g.file}): ${g.examples} example${g.examples === 1 ? "" : "s"} from ${g.source}${g.path ? ` → ${g.path}` : ""}`,
    );
  }
  for (const f of report.failed) {
    lines.push(`! ${f.component} (${f.file}): ${f.error}`);
  }
  return lines.join("\n");
}
