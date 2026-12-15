import { DurableObject } from "cloudflare:workers";
import { verifyOfficeAdmin } from "../lib/cloudflare-access.ts";
import { ipv4Network } from "../lib/network-scope.ts";
import {
  adminView, changeSettings, completeScan, getSettings, importSettings,
  savedScanSnapshots, scanNetworkKeys, settingsForScanner, summarizeScanSnapshots,
} from "./office-settings.mjs";

const scanPath = "/api/office/scan";
const pollPath = "/api/scanner/poll";
const scannerSettingsPath = "/api/scanner/settings";
const importPath = "/api/scanner/import";
const adminPath = "/api/admin/settings";
const adminNetworksPath = "/api/admin/networks";
const scannerTimeout = 25_000;
const scanTimeout = 120_000;
const scanCooldown = 8_000;

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export class OfficeScanner extends DurableObject {
  heartbeat;

  async fetch(request) {
    const url = new URL(request.url);
    const address = request.headers.get("CF-Connecting-IP");
    const storage = this.ctx.storage.kv;
    const payload = url.pathname === pollPath || url.pathname === importPath || request.method === "PUT"
      ? await request.json().catch(() => null)
      : null;
    const now = Date.now();
    const state = storage.get("office") ?? { reading: null, job: null, completed: [] };
    const settings = getSettings(storage);
    const scannerOnline = Boolean(this.heartbeat && this.heartbeat.expires > now);
    const active = scannerOnline && this.heartbeat.revision === settings.scanRevision ? this.heartbeat.networks : [];
    const networkKeys = scanNetworkKeys(settings);
    const subnets = [...networkKeys.keys()];
    const snapshots = savedScanSnapshots(networkKeys, state.snapshots);
    const reading = snapshots ? summarizeScanSnapshots(settings, snapshots) : state.reading;

    if (url.pathname === adminNetworksPath) {
      const profiles = storage.get("networkProfiles") ?? {};
      return json({
        scannerOnline,
        detectedNetworks: scannerOnline
          ? this.heartbeat.detectedNetworks?.filter(({ subnet }) => !networkKeys.has(subnet)) ?? []
          : [],
        networks: subnets.map((subnet) => {
          const connection = active.find((network) => network.subnet === subnet);
          return {
            subnet,
            connected: Boolean(connection),
            windowsName: connection?.windowsName || profiles[subnet] || null,
            currentWindowsName: Boolean(connection?.windowsName),
            adapter: connection?.adapter ?? null,
          };
        }),
      });
    }

    if (url.pathname === scannerSettingsPath) return json({ coverage: settings.coverage });

    if (url.pathname === adminPath || url.pathname === importPath) {
      if (request.method === "GET") return json(adminView(settings, snapshots));
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ error: "Invalid settings." }, 400);
      const importing = url.pathname === importPath;
      if (importing ? settings.revision !== null : payload.revision !== settings.revision) {
        return json({ error: importing ? "Hosted settings already exist. Nothing was imported." :
          "The settings changed. Reload Manage devices and try again." }, 409);
      }
      try {
        const next = importing ? importSettings(payload) : changeSettings(settings, payload);
        storage.put("settings", next);
        return json(adminView(next, savedScanSnapshots(scanNetworkKeys(next), state.snapshots)));
      } catch (error) {
        return json({ error: error.message }, 400);
      }
    }

    if (url.pathname === pollPath) {
      if (!payload || typeof payload.ready !== "boolean") return json({ error: "Invalid scanner response." }, 400);
      const needsUpdate = settings.includeScanner === true && payload.canIncludeScanner !== true;
      const scopeMatches = payload.revision === settings.scanRevision;
      const eligible = !needsUpdate && settings.coverage.length > 0 && scopeMatches;
      const reportedNetworks = Array.isArray(payload.networks) ? payload.networks.slice(0, settings.coverage.length) : null;
      const networks = scopeMatches ? settings.coverage.flatMap(({ subnet, adapter }) => {
        const reported = reportedNetworks?.find((entry) => entry?.subnet === subnet && entry?.adapter === adapter);
        if (!reported && (!eligible || !payload.ready || reportedNetworks)) return [];
        const name = typeof reported?.name === "string" ? reported.name.trim().slice(0, 120) : "";
        return [{ subnet, adapter, windowsName: name, name: name || adapter }];
      }) : [];
      const scopedJobs = payload.partialCoverage === true;
      // The previous scanner already reports its active subnets. Give it only
      // the assigned scopes on the claim response, then restore its full list.
      const partialCoverage = scopedJobs || (reportedNetworks !== null && payload.canIncludeScanner === true);
      const detectedNetworks = new Map();
      if (Array.isArray(payload.detectedNetworks)) {
        for (const entry of payload.detectedNetworks.slice(0, 50)) {
          const adapter = typeof entry?.adapter === "string" ? entry.adapter.trim() : "";
          const network = typeof entry?.subnet === "string" && entry.subnet.length <= 18
            ? ipv4Network(entry.subnet) : null;
          if (!adapter || adapter.length > 120 || !network || network.subnet !== entry.subnet) continue;
          const name = typeof entry.name === "string" ? entry.name.trim().slice(0, 120) : "";
          detectedNetworks.set(JSON.stringify([adapter, network.subnet]), { adapter, name, ...network });
        }
      }
      const reachable = [...new Set(networks.map(({ subnet }) => subnet))].sort();
      const ready = eligible && (partialCoverage
        ? reachable.length > 0 && (!scopedJobs || payload.ready)
        : payload.ready && (!reportedNetworks || reachable.length === subnets.length));
      this.heartbeat = {
        address, expires: now + scannerTimeout, ready, needsUpdate, revision: settings.scanRevision, networks,
        partialCoverage, scanSubnets: partialCoverage ? reachable : null,
        detectedNetworks: [...detectedNetworks.values()],
      };
      if (scopeMatches) {
        const previousProfiles = storage.get("networkProfiles") ?? {};
        const profiles = Object.fromEntries(subnets.flatMap((subnet) => {
          const name = networks.find((network) => network.subnet === subnet && network.windowsName)?.windowsName ||
            previousProfiles[subnet];
          return name ? [[subnet, name]] : [];
        }));
        if (JSON.stringify(profiles) !== JSON.stringify(previousProfiles)) storage.put("networkProfiles", profiles);
      }
      const report = payload.completed;
      let changed = false;
      let observations;
      if (state.job?.claimed && state.job.id === report?.id) {
        const valid = report.ok === true && state.job.revision === report.revision &&
          report.revision === settings.scanRevision && state.job.expires > now;
        const submitted = state.job.compatibility
          ? { ...report, scannedSubnets: state.job.subnets }
          : report;
        observations = valid ? completeScan(settings, submitted, networkKeys, state.job.subnets) : null;
        if (observations) {
          state.reading = observations.reading;
          state.readingRevision = report.revision;
          if (observations.snapshots) {
            state.snapshots = { ...snapshots, ...observations.snapshots };
            state.reading = summarizeScanSnapshots(observations.settings, state.snapshots);
          } else {
            delete state.snapshots;
          }
          delete state.networkCounts;
        }
        state.completed = [{
          id: state.job.id, ok: !!observations, at: now, revision: report.revision, subnets: state.job.subnets,
        }, ...state.completed].slice(0, 8);
        state.job = null;
        changed = true;
      }
      if (state.job && (state.job.expires <= now || state.job.revision !== settings.scanRevision)) {
        state.completed = [{ id: state.job.id, ok: false, at: now }, ...state.completed].slice(0, 8);
        state.job = null;
        changed = true;
      }
      let jobId = null;
      let scanSubnets = null;
      let scannerSettings = settingsForScanner(settings);
      if (state.job?.subnets && !state.job.claimed && scopeMatches &&
          (!partialCoverage || state.job.subnets.some((subnet) => !reachable.includes(subnet)))) {
        state.completed = [{ id: state.job.id, ok: false, at: now }, ...state.completed].slice(0, 8);
        state.job = null;
        changed = true;
      }
      if (ready && payload.available === true && state.job && !state.job.claimed &&
          (state.job.subnets || (payload.ready && (!reportedNetworks || reachable.length === subnets.length)))) {
        state.job.claimed = true;
        jobId = state.job.id;
        scanSubnets = state.job.subnets ?? null;
        if (scanSubnets && !scopedJobs) {
          state.job.compatibility = true;
          const selectedAdapters = new Set(networks.map(({ subnet, adapter }) => `${subnet}|${adapter}`));
          const selected = settings.coverage.filter(({ subnet, adapter }) =>
            scanSubnets.includes(subnet) && selectedAdapters.has(`${subnet}|${adapter}`));
          scannerSettings = { ...scannerSettings, coverage: selected };
        }
        changed = true;
      }
      if (changed) {
        this.ctx.storage.transactionSync(() => {
          if (observations) storage.put("settings", observations.settings);
          storage.put("office", state);
        });
      }
      return json({ jobId, scanSubnets, partialCoverage: true, settings: scannerSettings });
    }

    const scannerReady = scannerOnline && this.heartbeat.ready && this.heartbeat.revision === settings.scanRevision;
    const onOfficeConnection = Boolean(address && scannerOnline && address === this.heartbeat.address);
    const canScan = onOfficeConnection && scannerReady;

    if (request.method === "POST") {
      if (!canScan) return json({ error: "Connect to the office network while the scanner is online." }, 403);
      if (state.job && state.job.expires > now && state.job.revision === settings.scanRevision) {
        return json({ jobId: state.job.id }, 202);
      }
      const previous = state.completed[0];
      const targets = this.heartbeat.scanSubnets ?? null;
      if (previous?.ok && previous.revision === settings.scanRevision && now - previous.at < scanCooldown &&
          JSON.stringify(previous.subnets ?? null) === JSON.stringify(targets)) {
        return json({ jobId: previous.id }, 202);
      }
      state.job = {
        id: crypto.randomUUID(), expires: now + scanTimeout, claimed: false, revision: settings.scanRevision, subnets: targets,
      };
      storage.put("office", state);
      return json({ jobId: state.job.id }, 202);
    }

    const jobId = url.searchParams.get("job");
    const completed = jobId && state.completed.find((job) => job.id === jobId);
    const result = completed ? (completed.ok ? "complete" : "failed") :
      jobId && state.job?.id === jobId && state.job.expires > now ? "pending" : jobId ? "failed" : null;
    const showNetworks = onOfficeConnection || request.headers.get("X-Office-Admin") === "1";
    return json({
      reading,
      unscannedNetworkCount: snapshots ? subnets.length - Object.keys(snapshots).length : null,
      scannerOnline,
      scannerReady,
      scannerNeedsUpdate: scannerOnline && settings.includeScanner === true && this.heartbeat.needsUpdate === true,
      scannerNeedsCoverageUpdate: scannerOnline && !this.heartbeat.partialCoverage && !scannerReady &&
        active.length > 0 && new Set(active.map(({ subnet }) => subnet)).size < subnets.length,
      canScan,
      result,
      ...(showNetworks && {
        networks: subnets.map((subnet, index) => {
          const connected = active.find((network) => network.subnet === subnet);
          const snapshot = snapshots?.[subnet];
          const count = snapshots
            ? snapshot ? summarizeScanSnapshots(settings, { [subnet]: snapshot }).extraDeviceCount : null
            : state.networkCounts?.[subnet] ?? null;
          return {
            subnet,
            label: settings.networkLabels?.[subnet] || `Network ${index + 1}`,
            connectedName: connected?.name ?? null,
            count,
            scannedAt: count === null ? null : snapshot?.scannedAt ?? state.reading?.scannedAt ?? null,
          };
        }),
      }),
      previous: !canScan || state.readingRevision !== settings.scanRevision || state.completed[0]?.ok === false ||
        result === "failed" || now - Date.parse(reading?.scannedAt) >= 60_000 ||
        Boolean(snapshots && Object.values(snapshots).some(({ scannedAt }) => now - Date.parse(scannedAt) >= 60_000)),
    });
  }
}

function sessionToken(request) {
  return request.headers.get("Cf-Access-Jwt-Assertion") ??
    request.headers.get("Cookie")?.match(/(?:^|;\s*)CF_Authorization=([^;]+)/)?.[1];
}

function adminAllowed(request, env) {
  return verifyOfficeAdmin(sessionToken(request), env.OFFICE_ACCESS_TEAM_DOMAIN, env.OFFICE_ACCESS_ADMIN_AUDIENCE);
}

async function limitedBody(request, maximum) {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let length = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.byteLength;
    if (length > maximum) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const adminHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Manage devices · Empty Office</title><link rel="stylesheet" href="/styles.css">
<script type="module" src="/admin.mjs"></script>
</head>
<body><main class="page admin-page"><section class="card admin-card" aria-labelledby="title">
<a class="back-link" href="/">← Back to Empty Office</a>
<header><h1 id="title">Manage devices</h1><p>Review the last detected devices and change what the scanner counts.</p></header>
<p id="status" class="status" role="status">Loading saved devices…</p><div id="settings"></div>
</section></main></body></html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { pathname } = url;
    const { method } = request;
    if (pathname === "/api/session" && method === "GET") return json({ admin: await adminAllowed(request, env) });
    if ((pathname === "/admin" || pathname === "/admin/") && method === "GET") {
      if (!await adminAllowed(request, env)) return new Response("Administrator sign-in required.", { status: 403 });
      return new Response(adminHtml, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }
    const scannerWrite = (pathname === pollPath || pathname === importPath) && method === "POST";
    const scannerRoute = scannerWrite || (pathname === scannerSettingsPath && method === "GET");
    const adminRoute = (pathname === adminPath && ["GET", "PUT"].includes(method)) ||
      (pathname === adminNetworksPath && method === "GET");
    const publicRoute = pathname === scanPath && ["GET", "POST"].includes(method);
    if (!(scannerRoute || adminRoute || publicRoute)) return new Response("Not found", { status: 404 });

    if (scannerRoute && (!env.SCANNER_TOKEN || request.headers.get("Authorization") !== `Bearer ${env.SCANNER_TOKEN}`)) {
      return json({ error: "Scanner authentication required." }, 401);
    }
    if (adminRoute && !await adminAllowed(request, env)) return json({ error: "Administrator sign-in required." }, 403);
    if (!scannerRoute && method !== "GET" && request.headers.get("Origin") !== url.origin) {
      return json({ error: "Open the hosted dashboard to make this change." }, 403);
    }
    const body = method === "PUT" || scannerWrite ? await limitedBody(request, scannerWrite ? 1_048_576 : 32_768) : undefined;
    if (body === null) return json({ error: "Request is too large." }, 413);
    const headers = new Headers({ "CF-Connecting-IP": request.headers.get("CF-Connecting-IP") ?? "" });
    if (publicRoute && method === "GET" && sessionToken(request) && await adminAllowed(request, env)) {
      headers.set("X-Office-Admin", "1");
    }
    return env.OFFICE.getByName("beta").fetch(new Request(url, {
      method, body, headers,
    }));
  },
};
