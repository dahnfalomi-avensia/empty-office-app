import { captureBaseline } from "../lib/baseline.ts";
import { ScanError } from "../lib/scanner.ts";

if (!process.argv.includes("--confirm-empty")) {
  console.error("Confirm the office is physically empty, then run npm run baseline -- --confirm-empty.");
  process.exit(1);
}

try {
  process.loadEnvFile(".env.local");
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

try {
  const count = await captureBaseline();
  console.log(`Baseline saved with ${count} visible infrastructure devices.`);
} catch (error) {
  console.error(error instanceof ScanError ? error.message : "Could not save the baseline.");
  process.exitCode = 1;
}
