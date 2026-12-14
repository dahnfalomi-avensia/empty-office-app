import { mkdir, mkdtemp, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { getAsset } from "node:sea";
import { Writable } from "node:stream";
import { betaUrl, runHostedScanner, scannerConfig } from "../lib/hosted-connector.mjs";
import { runWindowsScanner } from "../lib/scanner.ts";

const folder = join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "Empty Office");
const configPath = join(folder, "scanner.json");
const stop = new AbortController();

async function setup(previous) {
  if (!process.stdin.isTTY) throw new Error("Open Empty Office Scanner interactively to enter its settings.");
  let hide = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hide) process.stdout.write(chunk, encoding);
      done();
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true });
  terminal.once("SIGINT", () => stop.abort());
  try {
    const defaultUrl = previous?.url ?? betaUrl;
    const url = (await terminal.question(`Dashboard address [${defaultUrl}]: `, { signal: stop.signal })).trim() || defaultUrl;
    process.stdout.write("Scanner token (hidden while typing): ");
    hide = true;
    let token;
    try {
      token = await terminal.question("", { signal: stop.signal });
    } finally {
      hide = false;
      process.stdout.write("\n");
    }
    const config = scannerConfig(url, token);
    await mkdir(folder, { recursive: true });
    await writeFile(configPath, JSON.stringify(config, null, 2));
    return config;
  } finally {
    terminal.close();
  }
}

async function getConfig(reconfigure) {
  let saved;
  try {
    saved = JSON.parse(await readFile(configPath, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT" && !reconfigure) {
      throw new Error("The saved scanner settings could not be read. Open this app with --configure to enter them again.");
    }
  }
  if (reconfigure || !saved) return setup(saved);
  return scannerConfig(saved.url, saved.token);
}

async function main(args) {
  if (args.includes("--help")) {
    console.log("Empty Office Scanner\n  --configure   Change the dashboard address or scanner token\n  --interfaces  Show this PC’s network adapters\n  Ctrl+C        Stop the scanner");
    return;
  }

  console.log("Empty Office Scanner");
  const list = args.includes("--interfaces");
  const config = list ? null : await getConfig(args.includes("--configure"));
  const directory = await mkdtemp(join(tmpdir(), "empty-office-scanner-"));
  const scriptPath = join(directory, "windows-neighbors.ps1");

  try {
    await writeFile(scriptPath, getAsset("windows-neighbors.ps1", "utf8"));
    if (list) {
      const { stdout } = await runWindowsScanner(["-List"], process.env, { scriptPath, signal: stop.signal });
      console.log(stdout.trim());
      return;
    }

    console.log(`Dashboard: ${config.url}`);
    console.log("Leave this window open. Press Ctrl+C to stop the scanner.");
    await runHostedScanner(config, {
      signal: stop.signal, scriptPath,
      status: (message) => console.log(`[${new Date().toLocaleTimeString()}] ${message}`),
    });
  } finally {
    await rm(scriptPath, { force: true });
    await rmdir(directory);
  }
}

process.once("SIGINT", () => stop.abort());
main(process.argv.slice(2)).catch(async (error) => {
  if (stop.signal.aborted) return;
  console.error(error.message);
  process.exitCode = 1;
  if (!process.stdin.isTTY || process.argv.length > 2) return;
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await terminal.question("Press Enter to close.");
  } finally {
    terminal.close();
  }
});
