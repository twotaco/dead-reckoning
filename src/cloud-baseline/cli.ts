import { loadCloudBaselineConfig } from "./config.js";
import { writePrivateReport } from "./report-file.js";
import { assertReportContainsNoConfiguredSecrets, runCloudBaseline } from "./runner.js";

async function main(): Promise<void> {
  const config = loadCloudBaselineConfig(process.env);
  const report = await runCloudBaseline(config);
  assertReportContainsNoConfiguredSecrets(report, config);
  const output = `${JSON.stringify(report, null, 2)}\n`;

  if (config.reportPath) {
    await writePrivateReport(config.reportPath, output);
  }
  process.stdout.write(output);
  process.exitCode = report.overall === "go" ? 0 : 1;
}

main().catch(() => {
  const failure = {
    schemaVersion: 1,
    overall: "no-go",
    checks: [],
    failure: { category: "runtime", code: "CloudBaselineCommandFailed" },
  };
  process.stdout.write(`${JSON.stringify(failure, null, 2)}\n`);
  process.exitCode = 1;
});
