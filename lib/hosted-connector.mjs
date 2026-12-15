import { setTimeout as delay } from "node:timers/promises";
import { scanHostedOffice } from "./baseline.ts";
import { selectHostedScanScopes } from "./scan-access.ts";

export const betaUrl = "https://empty-office-beta.dahnfalomi.workers.dev";

export function scannerConfig(url, token) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Enter the HTTPS address of your Empty Office dashboard.");
  }
  if (parsed.protocol !== "https:" || parsed.href !== parsed.origin + "/") {
    throw new Error("Enter the dashboard address without a path, for example " + betaUrl);
  }
  if (typeof token !== "string" || !token.trim() || /\s/.test(token.trim())) {
    throw new Error("Enter the scanner token supplied by your Empty Office administrator.");
  }
  return { url: parsed.origin, token: token.trim() };
}

export async function sendScannerMessage(config, path, payload, signal) {
  const timeout = AbortSignal.timeout(10_000);
  const response = await fetch(new URL(path, config.url), {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: "error",
  });
  if (response.status === 401) throw new Error("The dashboard rejected the scanner token. Check with your administrator.");
  if (response.status === 404) throw new Error("The dashboard is offline or the saved address is incorrect.");
  if (!response.ok) throw new Error(`The dashboard returned HTTP ${response.status}.`);
  return response.json();
}

export async function runHostedScanner(config, { signal, scriptPath, status = console.log } = {}) {
  let scan;
  let completed = null;
  let settings;
  let lastMessage;
  function show(message) {
    if (message === lastMessage) return;
    lastMessage = message;
    status(message);
  }

  async function runScan(id, mode, { coverage, key, revision, includeScanner }) {
    try {
      const partial = mode === "partial";
      show(partial ? "Scanning reachable office networks…" : "Scanning the office network…");
      const { selected, unavailable } = selectHostedScanScopes(coverage);
      const result = selected.length && (partial ? unavailable.length > 0 : unavailable.length === 0)
        ? await scanHostedOffice(selected, key, { scriptPath, signal, includeScanner, partial })
        : { ok: false };
      completed = { id, revision, ...result };
    } catch {
      completed = { id, revision, ok: false };
    }
  }

  while (!signal?.aborted) {
    try {
      const revision = settings?.revision;
      const coverage = settings?.coverage ?? [];
      const { selected, unavailable, adapters } = selectHostedScanScopes(coverage);
      const ready = selected.length > 0 && unavailable.length === 0;
      const partialReady = selected.length > 0 && unavailable.length > 0;
      const report = completed;
      const cloud = await sendScannerMessage(config, "/api/scanner/poll", {
        ready, partialReady, available: !scan, revision, completed: report, canIncludeScanner: true,
      }, signal);
      if (completed === report) completed = null;
      settings = cloud.settings;
      if (report) status(!report.ok ? "Scan incomplete. The previous count is still available." :
        report.scannedScopes ? "Reachable-network scan submitted." : "Scan submitted.");
      if (settings?.revision !== revision) continue;
      if (cloud.jobId && !scan && settings?.key) {
        scan = runScan(cloud.jobId, cloud.jobMode, settings).finally(() => { scan = undefined; });
      } else if (!scan) {
        if (!settings?.coverage.length) {
          show("Connected. Set the scan coverage in Manage devices.");
        } else if (ready) {
          show("Connected. Ready to scan from the hosted dashboard.");
        } else {
          const expected = unavailable.map(({ adapters, subnet }) => `${adapters.join(" or ")} (${subnet})`).join(", ");
          const detected = adapters.map(({ name, cidr }) => `${name} (${cidr})`).join(", ");
          const availability = partialReady ? "Ready to scan reachable networks. Whole-office scan requires all configured networks." :
            "Waiting for the configured office network.";
          show(`Connected. ${availability}\nExpected: ${expected}\nWindows reports: ${detected || "no active IPv4 adapter"}`);
        }
      }
    } catch (error) {
      if (!signal?.aborted) show(`${error.message} Retrying…`);
    }
    try {
      await delay(8000, undefined, { signal });
    } catch (error) {
      if (!signal?.aborted) throw error;
    }
  }
  await scan;
}
