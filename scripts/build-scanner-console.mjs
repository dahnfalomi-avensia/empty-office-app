import { execFileSync } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inject } from "postject";
import { rolldown } from "rolldown";

if (process.platform !== "win32" || !process.version.startsWith("v24.")) {
  throw new Error("Build the scanner on Windows using Node.js 24.");
}

const local = fileURLToPath(new URL("../.local/", import.meta.url));
await mkdir(local, { recursive: true });
const scratch = await mkdtemp(join(local, "scanner-build-"));
const main = join(scratch, "scanner.cjs");
const config = join(scratch, "sea.json");
const blob = join(scratch, "scanner.blob");
const executable = join(scratch, "Empty Office Scanner.exe");

try {
  const bundle = await rolldown({
    input: fileURLToPath(new URL("./scanner-console.mjs", import.meta.url)),
    platform: "node",
    external: [/^node:/],
  });
  try {
    await bundle.write({ file: main, format: "cjs", codeSplitting: false });
  } finally {
    await bundle.close();
  }

  await writeFile(config, JSON.stringify({
    main, output: blob,
    disableExperimentalSEAWarning: true,
    execArgvExtension: "none",
    assets: { "windows-neighbors.ps1": fileURLToPath(new URL("../lib/windows-neighbors.ps1", import.meta.url)) },
  }));
  execFileSync(process.execPath, ["--experimental-sea-config", config], { stdio: "inherit" });
  await copyFile(process.execPath, executable);
  await inject(executable, "NODE_SEA_BLOB", await readFile(blob), {
    sentinelFuse: "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2",
  });

  const folder = join(local, `windows-scanner-${process.arch}`);
  await mkdir(folder, { recursive: true });
  let output = join(folder, "Empty Office Scanner.exe");
  try {
    await rename(executable, output);
  } catch (error) {
    if (!["EPERM", "EBUSY"].includes(error.code)) throw error;
    await access(output);
    output = join(folder, `Empty Office Scanner-${new Date().toISOString().replace(/[:.]/g, "-")}.exe`);
    await rename(executable, output);
  }
  console.log(output);
} finally {
  for (const path of [main, config, blob, executable]) await rm(path, { force: true });
  await rmdir(scratch);
}
