import { describeMocksReport, generateMocks } from "@diatomic-app/design";

/** Generate or regenerate mock examples in `diatomic/examples/` for repos without Storybook. */
export async function mocksCommand(
  project: string,
  root: string,
  options: { component?: string; overwrite?: boolean; dryRun?: boolean } = {},
): Promise<number> {
  try {
    const report = await generateMocks(project, root, options);
    process.stdout.write(`${describeMocksReport(report, Boolean(options.dryRun))}\n`);
    return report.failed.length > 0 ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
