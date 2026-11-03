#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { stderr, stdout } from "node:process";
import { FfmpegFrameCaptureRunner } from "./ffmpeg-frame-capture.js";
import {
  assertTapoManifestIsSanitized,
  runTapoFrameProbe,
  type PrivateRtspConfiguration,
  type TapoProbeOptions,
} from "./probe.js";

type CliOptions = Omit<TapoProbeOptions, "configuration"> & Readonly<{ outputPath?: string }>;

function argumentValue(arguments_: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return arguments_.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function parsePositiveInteger(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

export function parseCliOptions(arguments_: readonly string[]): CliOptions {
  const outputPath = argumentValue(arguments_, "output");
  return {
    installedDeviceId: argumentValue(arguments_, "device-id") ?? "tapo-c520ws",
    timeoutMs: parsePositiveInteger(argumentValue(arguments_, "timeout-ms"), 10_000, "timeout-ms"),
    reconnectDelayMs: parsePositiveInteger(
      argumentValue(arguments_, "reconnect-delay-ms"),
      1_000,
      "reconnect-delay-ms",
    ),
    maximumFrameBytes: parsePositiveInteger(
      argumentValue(arguments_, "maximum-frame-bytes"),
      10 * 1024 * 1024,
      "maximum-frame-bytes",
    ),
    ...(outputPath ? { outputPath } : {}),
  };
}

export function readPrivateConfiguration(environment: NodeJS.ProcessEnv): PrivateRtspConfiguration | undefined {
  const url = environment.TAPO_C520WS_RTSP_URL;
  return url ? { url } : undefined;
}

function privateCanaries(configuration: PrivateRtspConfiguration | undefined): string[] {
  if (!configuration) return [];
  const canaries = [configuration.url];
  try {
    const parsed = new URL(configuration.url);
    canaries.push(parsed.username, parsed.password, parsed.hostname);
  } catch {
    // The full invalid value is still checked and is never copied into the manifest.
  }
  return canaries;
}

export async function main(): Promise<void> {
  const cli = parseCliOptions(process.argv.slice(2));
  const configuration = readPrivateConfiguration(process.env);
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const manifest = await runTapoFrameProbe(
      {
        installedDeviceId: cli.installedDeviceId,
        timeoutMs: cli.timeoutMs,
        reconnectDelayMs: cli.reconnectDelayMs,
        maximumFrameBytes: cli.maximumFrameBytes,
        ...(configuration ? { configuration } : {}),
      },
      {
        frameCaptureRunner: new FfmpegFrameCaptureRunner(),
        now: () => new Date(),
        sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
      },
      controller.signal,
    );
    assertTapoManifestIsSanitized(manifest, privateCanaries(configuration));
    const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
    if (cli.outputPath) {
      const absoluteOutput = resolve(cli.outputPath);
      await mkdir(dirname(absoluteOutput), { recursive: true });
      await writeFile(absoluteOutput, serialized, { encoding: "utf8", mode: 0o600 });
    }
    stdout.write(serialized);
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(() => {
    stderr.write("Tapo C520WS frame probe failed before a sanitized Capability Manifest could be produced.\n");
    process.exitCode = 1;
  });
}
