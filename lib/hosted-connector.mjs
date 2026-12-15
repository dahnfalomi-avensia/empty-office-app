import { setTimeout as delay } from "node:timers/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { scanHostedOffice } from "./baseline.ts";
import { selectHostedScanScopes } from "./scan-access.ts";
import { ipv4Network } from "./network-scope.ts";

export const betaUrl = "https://empty-office-beta.dahnfalomi.workers.dev";
const run = promisify(execFile);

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
  let partialCoverage = false;
  let lastMessage;
  let profiles = new Map();
  let physicalAdapters = new Set();
  let profileKey;
  let profilesExpire = 0;
  let readingProfiles = false;
  function show(message) {
    if (message === lastMessage) return;
    lastMessage = message;
    status(message);
  }

  async function runScan(id, { coverage, key, revision, includeScanner }, targets) {
    try {
      show("Scanning the office network…");
      const { selected, unavailable } = selectHostedScanScopes(targets
        ? coverage.filter(({ subnet }) => targets.includes(subnet)) : coverage);
      const reachable = new Set(selected.map(({ subnet }) => subnet));
      const ready = selected.length && (targets
        ? targets.every((subnet) => reachable.has(subnet)) : !unavailable.length);
      const result = ready
        ? await scanHostedOffice(selected, key, { scriptPath, signal, includeScanner })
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
      const ready = selected.length > 0 && (partialCoverage || unavailable.length === 0);
      const key = JSON.stringify(adapters);
      if (key !== profileKey) {
        profiles = new Map();
        physicalAdapters = new Set();
      }
      if (adapters.length && process.platform === "win32" && !readingProfiles &&
          (key !== profileKey || Date.now() >= profilesExpire)) {
        profileKey = key;
        profilesExpire = Date.now() + 30_000;
        readingProfiles = true;
        void run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; " +
          "$physical = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Name); " +
          "$profiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Select-Object InterfaceAlias,Name); " +
          "@{ adapters = $physical; profiles = $profiles } | ConvertTo-Json -Compress",
        ], { timeout: 4000, windowsHide: true, signal }).then(({ stdout }) => {
          const report = JSON.parse(stdout);
          profiles = new Map(report.profiles.map(({ InterfaceAlias, Name }) => [InterfaceAlias, Name]));
          physicalAdapters = new Set(report.adapters);
        }).catch(() => {}).finally(() => { readingProfiles = false; });
      }
      const report = completed;
      const detectedNetworks = adapters.flatMap(({ name: adapter, cidr }) => {
        if (!physicalAdapters.has(adapter) || cidr.startsWith("169.254.")) return [];
        const network = ipv4Network(cidr);
        return network ? [{ adapter, subnet: network.subnet, name: profiles.get(adapter) }] : [];
      });
      const cloud = await sendScannerMessage(config, "/api/scanner/poll", {
        ready, available: !scan, revision, completed: report, canIncludeScanner: true, partialCoverage: true,
        networks: selected.map(({ adapter, subnet }) => ({ adapter, subnet, name: profiles.get(adapter) })),
        detectedNetworks,
      }, signal);
      if (completed === report) completed = null;
      settings = cloud.settings;
      partialCoverage = cloud.partialCoverage === true;
      if (report) status(report.ok ? "Scan submitted." : "Scan incomplete. The previous count is still available.");
      if (settings?.revision !== revision) continue;
      if (cloud.jobId && !scan && settings?.key) {
        scan = runScan(cloud.jobId, settings, cloud.scanSubnets).finally(() => {
          scan = undefined;
        });
      } else if (!scan) {
        if (!settings?.coverage.length) {
          show("Connected. Set the scan coverage in Manage devices.");
        } else if (ready) {
          show(`Ready to scan ${[...new Set(selected.map(({ subnet }) => subnet))].join(", ")} from the hosted dashboard.`);
        } else {
          const expected = unavailable.map(({ adapters, subnet }) => `${adapters.join(" or ")} (${subnet})`).join(", ");
          const detected = adapters.map(({ name, cidr }) => `${name} (${cidr})`).join(", ");
          show(`Connected. Waiting for the configured office network.\nExpected: ${expected}\nWindows reports: ${detected || "no active IPv4 adapter"}`);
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
