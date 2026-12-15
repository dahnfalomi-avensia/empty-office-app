import { DurableObject } from "cloudflare:workers";
import { verifyOfficeAdmin } from "../lib/cloudflare-access.ts";
import { scanScopeKey } from "../lib/network-scope.ts";
import { adminView, changeSettings, completeScan, getSettings, importSettings, settingsForScanner } from "./office-settings.mjs";

const scanPath = "/api/office/scan";
const pollPath = "/api/scanner/poll";
const scannerSettingsPath = "/api/scanner/settings";
const importPath = "/api/scanner/import";
const adminPath = "/api/admin/settings";
const scannerTimeout = 25_000;
const scanTimeout = 120_000;
const scanCooldown = 8_000;

function json(body, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function partialSubnets(coverage, scopes) {
  if (!Array.isArray(scopes) || scopes.length === 0) return null;
  const available = new Map(coverage.map((scope) => [scanScopeKey(scope), scope.subnet]));
  const scanned = new Set(scopes.map((scope) => scope && scanScopeKey(scope)));
  if (scanned.size !== scopes.length || scanned.size >= available.size ||
    [...scanned].some((scope) => !available.has(scope))) return null;
  return [...new Set([...scanned].map((scope) => available.get(scope)))];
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

    if (url.pathname === scannerSettingsPath) return json({ coverage: settings.coverage });

    if (url.pathname === adminPath || url.pathname === importPath) {
      if (request.method === "GET") return json(adminView(settings));
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return json({ error: "Invalid settings." }, 400);
      const importing = url.pathname === importPath;
      if (importing ? settings.revision !== null : payload.revision !== settings.revision) {
        return json({ error: importing ? "Hosted settings already exist. Nothing was imported." :
          "The settings changed. Reload Manage devices and try again." }, 409);
      }
      try {
        const next = importing ? importSettings(payload) : changeSettings(settings, payload);
        storage.put("settings", next);
        return json(adminView(next));
      } catch (error) {
        return json({ error: error.message }, 400);
      }
    }

    if (url.pathname === pollPath) {
      if (!payload || typeof payload.ready !== "boolean") return json({ error: "Invalid scanner response." }, 400);
      const needsUpdate = settings.includeScanner === true && payload.canIncludeScanner !== true;
      const current = !needsUpdate && settings.coverage.length > 0 && payload.revision === settings.scanRevision;
      const ready = current && payload.ready;
      const partialReady = current && !ready && payload.partialReady === true;
      this.heartbeat = { address, expires: now + scannerTimeout, ready, partialReady, needsUpdate, revision: settings.scanRevision };
      const report = payload.completed;
      let changed = false;
      let observations;
      if (state.job?.claimed && state.job.id === report?.id) {
        const { id, mode, address: requestAddress } = state.job;
        const valid = report.ok === true && state.job.revision === report.revision &&
          report.revision === settings.scanRevision && state.job.expires > now;
        const partial = mode === "partial";
        const subnets = valid && partial ? partialSubnets(settings.coverage, report.scannedScopes) : null;
        observations = valid && (!partial || subnets) ? completeScan(settings, report, { partial }) : null;
        if (observations && !partial) {
          state.reading = observations.reading;
          state.readingRevision = report.revision;
        }
        const completed = { id, mode, ok: !!observations, at: now, revision: report.revision };
        if (partial && observations) completed.partialReading = { ...observations.reading, subnets };
        if (partial) completed.address = requestAddress;
        state.completed = [completed, ...state.completed].slice(0, 8);
        state.job = null;
        changed = true;
      }
      let jobId = null;
      let jobMode;
      if (state.job) {
        const { id, mode, address: requestAddress, revision, expires, claimed } = state.job;
        const idle = !claimed && payload.available === true;
        const canClaim = mode === "partial" ? partialReady && requestAddress === address : ready;
        if (expires <= now || revision !== settings.scanRevision || (idle && current && !canClaim)) {
          state.completed = [{ id, mode, address: requestAddress, ok: false, at: now }, ...state.completed].slice(0, 8);
          state.job = null;
          changed = true;
        } else if (idle && canClaim) {
          state.job.claimed = true;
          jobId = id;
          jobMode = mode;
          changed = true;
        }
      }
      if (changed) {
        this.ctx.storage.transactionSync(() => {
          if (observations?.settings) storage.put("settings", observations.settings);
          storage.put("office", state);
        });
      }
      return json({ jobId, jobMode, settings: settingsForScanner(settings) });
    }

    const scannerOnline = Boolean(this.heartbeat && this.heartbeat.expires > now);
    const currentScanner = scannerOnline && this.heartbeat.revision === settings.scanRevision;
    const scannerReady = currentScanner && this.heartbeat.ready;
    const sameNetwork = Boolean(address && currentScanner && address === this.heartbeat.address);
    const canScan = sameNetwork && scannerReady;
    const canScanPartial = sameNetwork && this.heartbeat.partialReady;
    const previous = state.completed.find((job) => job.mode !== "partial");

    if (request.method === "POST") {
      const partial = url.searchParams.get("mode") === "partial";
      if (!(partial ? canScanPartial : canScan)) {
        return json({ error: partial ? "A reachable-network scan is no longer available." :
          "Connect to the office network while the scanner is online." }, 403);
      }
      if (state.job && state.job.expires > now && state.job.revision === settings.scanRevision) {
        if (partial !== (state.job.mode === "partial") || (partial && state.job.address !== address)) {
          return json({ error: "Another scan is in progress. Try again when it finishes." }, 409);
        }
        return json({ jobId: state.job.id }, 202);
      }
      if (!partial && previous?.ok && previous.revision === settings.scanRevision && now - previous.at < scanCooldown) {
        return json({ jobId: previous.id }, 202);
      }
      state.job = { id: crypto.randomUUID(), expires: now + scanTimeout, claimed: false, revision: settings.scanRevision };
      if (partial) Object.assign(state.job, { mode: "partial", address });
      storage.put("office", state);
      return json({ jobId: state.job.id }, 202);
    }

    const jobId = url.searchParams.get("job");
    const completed = jobId && state.completed.find((job) => job.id === jobId &&
      (job.mode !== "partial" || job.address === address));
    const result = completed ? (completed.ok ? "complete" : "failed") :
      jobId && state.job?.id === jobId && state.job.expires > now ? "pending" : jobId ? "failed" : null;
    return json({
      reading: state.reading,
      scannerOnline,
      scannerReady,
      scannerNeedsUpdate: scannerOnline && settings.includeScanner === true && this.heartbeat.needsUpdate === true,
      canScan,
      canScanPartial,
      partialReading: completed?.partialReading,
      result,
      previous: !canScan || state.readingRevision !== settings.scanRevision || previous?.ok === false ||
        now - Date.parse(state.reading?.scannedAt) >= 60_000,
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
    const adminRoute = pathname === adminPath && ["GET", "PUT"].includes(method);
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
    return env.OFFICE.getByName("beta").fetch(new Request(url, {
      method, body, headers: { "CF-Connecting-IP": request.headers.get("CF-Connecting-IP") ?? "" },
    }));
  },
};
