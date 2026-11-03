import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stderr, stdout } from "node:process";
import {
  createManifest,
  probeBoundedCommand,
  probeTelemetry,
  type CommandApproval,
  type ObservedMotion,
  type ProbeDependencies,
  type RoombaPrivateConnection,
  type RoombaProbeClient,
} from "./probe.js";
import { createNarrowRoombaLocalClient } from "./local-client.js";

type Mode = "telemetry" | "command" | "both";

type CliOptions = {
  mode: Mode;
  durationSeconds: number;
  operationTimeoutMs: number;
  installedDeviceId: string;
  outputPath?: string;
  approval: CommandApproval;
};

function argumentValue(arguments_: string[], name: string): string | undefined {
  const prefix = `--${name}=`;
  return arguments_.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function hasFlag(arguments_: string[], name: string): boolean {
  return arguments_.includes(`--${name}`);
}

function parsePositiveInteger(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

export function parseCliOptions(arguments_: string[]): CliOptions {
  const mode = argumentValue(arguments_, "mode") ?? "both";
  if (mode !== "telemetry" && mode !== "command" && mode !== "both") {
    throw new Error("mode must be telemetry, command, or both");
  }
  const durationSeconds = parsePositiveInteger(argumentValue(arguments_, "duration-seconds"), 5, "duration-seconds");
  const approvalDuration = argumentValue(arguments_, "approve-bounded-start");
  const outputPath = argumentValue(arguments_, "output");
  return {
    mode,
    durationSeconds,
    operationTimeoutMs: parsePositiveInteger(argumentValue(arguments_, "timeout-ms"), 8_000, "timeout-ms"),
    installedDeviceId: argumentValue(arguments_, "device-id") ?? "roomba-960",
    ...(outputPath ? { outputPath } : {}),
    approval: {
      supervisorPresent: hasFlag(arguments_, "supervisor-present"),
      areaClear: hasFlag(arguments_, "area-clear"),
      confirmedDeviceModel: argumentValue(arguments_, "confirm-device-model") === "roomba-960" ? "roomba-960" : undefined,
      approvedDurationSeconds: approvalDuration === undefined ? undefined : Number(approvalDuration),
    },
  };
}

function readPrivateConnection(environment: NodeJS.ProcessEnv): RoombaPrivateConnection | undefined {
  const { ROOMBA_BLID: blid, ROOMBA_PASSWORD: password, ROOMBA_IP: ip, ROOMBA_FIRMWARE_VERSION: firmwareVersion } = environment;
  if (!blid || !password || !ip) return undefined;
  return { blid, password, ip, ...(firmwareVersion ? { firmwareVersion } : {}) };
}

async function askObservedMotion(): Promise<ObservedMotion> {
  if (!stdin.isTTY || !stdout.isTTY) return "unknown";
  const reader = createInterface({ input: stdin, output: stdout });
  try {
    const answer = (await reader.question("After the stop command: did you directly observe the Roomba begin physical motion? [yes/no/unknown] ")).trim().toLowerCase();
    if (answer === "yes" || answer === "y") return "yes";
    if (answer === "no" || answer === "n") return "no";
    return "unknown";
  } finally {
    reader.close();
  }
}

const dependencies: ProbeDependencies = {
  async createClient(connection) {
    return createNarrowRoombaLocalClient(connection);
  },
  now: () => new Date(),
  sleep: (milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)),
  observeMotion: askObservedMotion,
};

async function main(): Promise<void> {
  const options = parseCliOptions(process.argv.slice(2));
  const connection = readPrivateConnection(process.env);
  const probeOptions = {
    installedDeviceId: options.installedDeviceId,
    ...(connection ? { connection } : {}),
    operationTimeoutMs: options.operationTimeoutMs,
    durationSeconds: options.durationSeconds,
    commandApproval: options.approval,
  };

  const findings = [];
  if (options.mode === "telemetry" || options.mode === "both") {
    findings.push(await probeTelemetry(probeOptions, dependencies));
  }

  let activeClient: RoombaProbeClient | undefined;
  let emergencyStopStarted = false;
  const emergencyStop = async (): Promise<void> => {
    if (emergencyStopStarted) return;
    emergencyStopStarted = true;
    stderr.write("\nInterrupt received. Attempting one emergency stop and disconnect; the command will not be retried.\n");
    try {
      await activeClient?.stop();
    } catch {
      stderr.write("Software stop was not confirmed. Use the Roomba's physical controls immediately.\n");
    }
    try {
      await activeClient?.end();
    } finally {
      process.exitCode = 130;
    }
  };
  const onSignal = (): void => { void emergencyStop(); };

  if (options.mode === "command" || options.mode === "both") {
    stderr.write([
      "PROPOSED PHYSICAL ACTION",
      `  Device: ${options.installedDeviceId} (operator-confirmed iRobot Roomba 960 required)`,
      "  Capability: local.action.bounded-start-stop",
      `  Parameters: one start attempt; stop after ${options.durationSeconds} seconds`,
      "  Stopping condition: timer, Ctrl-C emergency stop, or physical device control",
      "  Intended observable result: supervising human sees the Roomba begin moving before stop",
      "  Automatic retries: none",
      "",
    ].join("\n"));
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    try {
      findings.push(await probeBoundedCommand(probeOptions, dependencies, (client) => {
        activeClient = client;
      }));
    } finally {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
  }

  const manifest = createManifest(options.installedDeviceId, new Date(), findings);
  const serialized = `${JSON.stringify(manifest, null, 2)}\n`;
  if (options.outputPath) {
    const absoluteOutput = resolve(options.outputPath);
    await mkdir(dirname(absoluteOutput), { recursive: true });
    await writeFile(absoluteOutput, serialized, { encoding: "utf8", mode: 0o600 });
  }
  stdout.write(serialized);
}

main().catch((error: unknown) => {
  const safeMessage = error instanceof Error ? error.message : "unknown probe failure";
  stderr.write(`Roomba viability probe failed before producing a manifest: ${safeMessage}\n`);
  process.exitCode = 1;
});
