import { chmod, writeFile } from "node:fs/promises";

export async function writePrivateReport(path: string, output: string): Promise<void> {
  await writeFile(path, output, { encoding: "utf8", mode: 0o600 });
  await chmod(path, 0o600);
}
