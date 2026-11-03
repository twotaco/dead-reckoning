#!/usr/bin/env node
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runHostBaselineProbe, type HostBaselineOptions } from "./host-baseline.js";

export function optionsFromEnvironment(environment: NodeJS.ProcessEnv): HostBaselineOptions {
  const timeout = Number(environment.DR_PROBE_TIMEOUT_MS ?? "5000");
  const options: HostBaselineOptions = {
    outboundHttpsUrl: environment.DR_PROBE_OUTBOUND_HTTPS_URL ?? "https://example.com/",
    timeoutMs: Number.isFinite(timeout) ? timeout : 5_000,
    restartStateFile:
      environment.DR_PROBE_RESTART_STATE_FILE ??
      join(tmpdir(), "dead-reckoning", "host-baseline-restart.json"),
  };

  if (environment.DR_PROBE_LOCAL_TCP_URL !== undefined) {
    options.localTcpUrl = environment.DR_PROBE_LOCAL_TCP_URL;
  }
  return options;
}

async function main(): Promise<void> {
  try {
    const manifest = await runHostBaselineProbe(optionsFromEnvironment(process.env));
    process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
  } catch {
    process.stderr.write("Host baseline probe failed before a sanitized Capability Manifest could be produced.\n");
    process.exitCode = 1;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}
