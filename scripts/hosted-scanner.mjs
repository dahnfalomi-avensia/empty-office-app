import { readFile } from "node:fs/promises";
import { exportHostedSettings } from "../lib/baseline.ts";
import { betaUrl, runHostedScanner, scannerConfig, sendScannerMessage } from "../lib/hosted-connector.mjs";

if (process.platform !== "win32") throw new Error("The hosted scanner requires Windows.");
const { SCANNER_TOKEN } = JSON.parse(await readFile(new URL("../.local/scanner-secrets.json", import.meta.url), "utf8"));
const config = scannerConfig(process.env.OFFICE_HOSTED_URL || betaUrl, SCANNER_TOKEN);

if (process.argv.includes("--import-local")) {
  await sendScannerMessage(config, "/api/scanner/import", await exportHostedSettings());
  console.log("Imported coverage, filters, and pseudonymous device history.");
} else {
  await runHostedScanner(config);
}
