import { runWindowsScanner } from "../lib/scanner.ts";

try {
  const { stdout } = await runWindowsScanner(["-List"]);
  console.log(stdout.trim());
} catch {
  console.error("Could not list Windows network interfaces.");
  process.exitCode = 1;
}
