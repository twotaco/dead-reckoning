import { readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { selectCapabilityPaths } from "./selection-gate.js";

const packageDirectory = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repositoryRoot = resolve(packageDirectory, "../..");
const defaultManifestDirectory = resolve(repositoryRoot, "artifacts/capability-manifest");
const defaultManifestPaths = [
  resolve(defaultManifestDirectory, "roomba-960.json"),
  resolve(defaultManifestDirectory, "tapo-c520ws.json"),
  resolve(defaultManifestDirectory, "owned-smart-device.json"),
];
const defaultOutputPath = resolve(defaultManifestDirectory, "selection.json");

export async function runSelectionGateCli(
  manifestPaths: readonly string[] = defaultManifestPaths,
  outputPath: string = defaultOutputPath,
): Promise<void> {
  const manifests = await Promise.all(
    manifestPaths.map(async (path) => JSON.parse(await readFile(path, "utf8")) as unknown),
  );
  const selection = selectCapabilityPaths(manifests);
  await writeFile(outputPath, `${JSON.stringify(selection, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  process.stdout.write(`${selection.status}: ${selection.realDeviceSlice.reason}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runSelectionGateCli().catch(() => {
    process.stderr.write("Capability selection failed before a safe selection record could be written.\n");
    process.exitCode = 1;
  });
}
