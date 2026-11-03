#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { stderr, stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { HomeAssistantSmartDeviceClient } from "./home-assistant-client.js";
import {
  assertSmartDeviceManifestIsSanitized,
  runSmartDeviceFallbackProbe,
  type ObservedTransition,
  type SmartDevicePrivateConfiguration,
  type SmartDeviceProbeOptions,
} from "./probe.js";

type CliOptions = Omit<SmartDeviceProbeOptions, "configuration" | "commandApproval"> & Readonly<{
  outputPath?: string;
  confirmedOwnedDevice: boolean;
  supervisorPresent: boolean;
  manualStopReady: boolean;
  approvedDurationSeconds?: number;
}>;

function argumentValue(arguments_: readonly string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return arguments_.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function hasFlag(arguments_: readonly string[], name: string): boolean {
  return arguments_.includes(`--${name}`);
}

function parsePositiveInteger(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

export function parseCliOptions(arguments_: readonly string[]): CliOptions {
  const outputPath = argumentValue(arguments_, "output");
  const approvedDuration = argumentValue(arguments_, "approve-bounded-on");
  return {
    installedDeviceId: argumentValue(arguments_, "device-id") ?? "owned-smart-device",
    operationTimeoutMs: parsePositiveInteger(argumentValue(arguments_, "timeout-ms"), 5_000, "timeout-ms"),
    durationSeconds: parsePositiveInteger(argumentValue(arguments_, "duration-seconds"), 5, "duration-seconds"),
    confirmedOwnedDevice: hasFlag(arguments_, "confirm-owned-smart-device"),
    supervisorPresent: hasFlag(arguments_, "supervisor-present"),
    manualStopReady: hasFlag(arguments_, "manual-stop-ready"),
    ...(approvedDuration === undefined
      ? {}
      : { approvedDurationSeconds: parsePositiveInteger(approvedDuration, 5, "approve-bounded-on") }),
    ...(outputPath ? { outputPath } : {}),
  };
}

export function readPrivateConfiguration(environment: NodeJS.ProcessEnv): SmartDevicePrivateConfiguration | undefined {
  const baseUrl = environment.SMART_DEVICE_HOME_ASSISTANT_URL;
  const token = environment.SMART_DEVICE_HOME_ASSISTANT_TOKEN;
  const entityId = environment.SMART_DEVICE_HOME_ASSISTANT_ENTITY_ID;
  return baseUrl && token && entityId ? { baseUrl, token, entityId } : undefined;
}

function privateCanaries(configuration: SmartDevicePrivateConfiguration | undefined): string[] {
  if (!configuration) return [];
  const canaries = [configuration.baseUrl, configuration.token, configuration.entityId];
  try {
    canaries.push(new URL(configuration.baseUrl).hostname);
  } catch {
    // The complete invalid value is already checked and is never copied into the manifest.
  }
  return canaries;
}

function sleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolveSleep, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Interrupted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolveSleep, milliseconds);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Interrupted", "AbortError"));
    }, { once: true });
  });
}

async function observeTransition(): Promise<ObservedTransition> {
  if (!stdin.isTTY || !stdout.isTTY) return "unknown";
  const prompt = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await prompt.question(
      "Did you directly observe the owned device turn on and then off as approved? [y/N] ",
    )).trim().toLowerCase();
    if (answer === "y" || answer === "yes") return "yes";
    if (answer === "n" || answer === "no" || answer === "") return "no";
    return "unknown";
  } finally {
    prompt.close();
  }
}

export async function main(): Promise<void> {
  const cli = parseCliOptions(process.argv.slice(2));
  const configuration = readPrivateConfiguration(process.env);
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    const manifest = await runSmartDeviceFallbackProbe(
      {
        installedDeviceId: cli.installedDeviceId,
        operationTimeoutMs: cli.operationTimeoutMs,
        durationSeconds: cli.durationSeconds,
        ...(configuration ? { configuration } : {}),
        commandApproval: {
          confirmedOwnedDevice: cli.confirmedOwnedDevice,
          supervisorPresent: cli.supervisorPresent,
          manualStopReady: cli.manualStopReady,
          approvedTransition: cli.approvedDurationSeconds === undefined ? undefined : "bounded-on-then-off",
          approvedDurationSeconds: cli.approvedDurationSeconds,
        },
      },
      {
        createClient: (privateConfiguration, timeoutMs) => new HomeAssistantSmartDeviceClient(privateConfiguration, timeoutMs),
        now: () => new Date(),
        sleep,
        observeTransition,
      },
      controller.signal,
    );
    assertSmartDeviceManifestIsSanitized(manifest, privateCanaries(configuration));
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
    stderr.write("Owned smart-device fallback probe failed before a sanitized Capability Manifest could be produced.\n");
    process.exitCode = 1;
  });
}
