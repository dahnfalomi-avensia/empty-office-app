import { officeTitle } from "./office-location.mjs";

const root = document.querySelector(".dashboard-card");
const button = root.querySelector("button");
const count = root.querySelector(".number");
const footer = root.querySelector(".scan-detail > span:last-child");
const notice = root.querySelector("#scan-access-note");
const badge = document.createElement("span");
badge.className = "previous-count-label";
badge.textContent = "Previous scan";
badge.hidden = true;
root.querySelector(".label").after(badge);
notice.setAttribute("role", "status");

const endpoint = "/api/office/scan";
let scanning = false;
let version = 0;
let connectionKey;
let switchingUntil = 0;

const networkPanel = document.createElement("details");
networkPanel.className = "network-summary";
networkPanel.hidden = true;
const summary = document.createElement("summary");
const total = document.createElement("strong");
summary.append("Networks", total);
const networkRows = document.createElement("div");
networkRows.className = "network-rows";
networkPanel.append(summary, networkRows);
notice.after(networkPanel);

const connection = document.createElement("p");
connection.className = "scan-detail";
connection.hidden = true;
root.querySelector(".scan-details").append(connection);

navigator.geolocation?.getCurrentPosition(({ coords }) => {
  const title = officeTitle(coords);
  if (title) root.querySelector("#title").textContent = document.title = title;
}, () => {}, { timeout: 10_000, maximumAge: 60_000 });

const timeLabel = (value) => new Date(value).toLocaleString([], {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});
let networkView;
function renderNetworks(networks, reading) {
  networkPanel.hidden = !networks?.length;
  if (networkPanel.hidden) return;
  total.textContent = `Total ${reading?.extraDeviceCount ?? "—"}`;
  const view = JSON.stringify(networks);
  if (view === networkView) return;
  networkView = view;
  networkRows.replaceChildren(...networks.map(({ label, subnet, connectedName, count, scannedAt }) => {
    const row = document.createElement("div");
    row.className = "network-row";
    const name = document.createElement("strong");
    name.textContent = connectedName || label;
    const address = document.createElement("span");
    address.textContent = subnet;
    const date = document.createElement(scannedAt ? "time" : "span");
    if (scannedAt) date.dateTime = scannedAt;
    date.textContent = scannedAt ? `Scanned ${timeLabel(scannedAt)}` : "No scan details";
    const badge = document.createElement("strong");
    badge.className = "network-count";
    badge.textContent = count ?? "—";
    row.append(name, address, date, badge);
    return row;
  }));
}

fetch("/api/session", { signal: AbortSignal.timeout(8000) })
  .then((response) => response.ok ? response.json() : null)
  .then((session) => {
    if (!session?.admin) return;
    const link = document.createElement("a");
    link.href = "/admin";
    link.className = "settings-link";
    link.textContent = "Manage devices";
    root.querySelector(".dashboard-footer").append(link);
  })
  .catch(() => {});

async function read(jobId) {
  const response = await fetch(jobId ? `${endpoint}?job=${encodeURIComponent(jobId)}` : endpoint, {
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new Error("Could not load the latest result.");
  return response.json();
}

function render({
  reading, scannerOnline, scannerReady, scannerNeedsUpdate, scannerNeedsCoverageUpdate,
  canScan, previous, networks, unscannedNetworkCount,
}, message) {
  const connected = networks?.filter(({ connectedName }) => connectedName) ?? [];
  const key = networks ? connected.map(({ subnet }) => subnet).join(",") : null;
  if (connectionKey !== undefined && key !== connectionKey) switchingUntil = Date.now() + 4000;
  connectionKey = key;
  const switching = Date.now() < switchingUntil;
  button.disabled = !canScan || scanning || switching;
  renderNetworks(networks, reading);
  connection.hidden = !switching && !networks?.length;
  connection.dataset.switching = String(switching);
  connection.textContent = switching ? "Switching network…" :
    connected.map(({ connectedName, subnet }) => `${connectedName} (${subnet})`).join(" · ") || "No saved network connected";
  button.setAttribute("aria-busy", String(scanning));
  button.textContent = scanning ? "Scanning…" : reading ? "Re-scan" : "Scan";
  badge.hidden = !(reading && previous);
  badge.textContent = "Previous scan";
  count.textContent = reading?.extraDeviceCount ?? "—";
  count.dataset.previous = String(!badge.hidden);
  count.setAttribute("aria-hidden", String(!reading));
  if (reading) {
    const time = document.createElement("time");
    time.dateTime = reading.scannedAt;
    time.textContent = new Date(reading.scannedAt).toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    footer.replaceChildren("Last scan ", time);
  } else {
    footer.textContent = "No scans yet";
  }
  const availability = !scannerOnline ? "Scanner offline." :
    scannerNeedsUpdate ? "Update the Windows scanner app to include the scanner PC." :
    scannerNeedsCoverageUpdate ? "Update the Windows scanner to scan one network at a time." :
    !scannerReady ? "Connect the scanner to a saved network." :
    !canScan ? "Connect to the office network to scan." : "";
  const pendingCoverage = reading && unscannedNetworkCount > 0
    ? `${unscannedNetworkCount} ${unscannedNetworkCount === 1 ? "network has" : "networks have"} no scan yet.` : "";
  notice.textContent = switching ? "" : [availability || message, pendingCoverage].filter(Boolean).join(" ");
  notice.hidden = !notice.textContent;
}

function disable(message) {
  button.disabled = true;
  button.setAttribute("aria-busy", "false");
  button.textContent = footer.querySelector("time") ? "Re-scan" : "Scan";
  badge.hidden = !footer.querySelector("time");
  count.dataset.previous = String(!badge.hidden);
  notice.textContent = message;
  notice.hidden = false;
}

async function refresh() {
  if (scanning || document.hidden) return;
  const started = ++version;
  try {
    const status = await read();
    if (started === version) render(status);
  } catch {
    if (started === version) disable("Could not refresh the scan status.");
  }
}

button.addEventListener("click", async () => {
  if (button.disabled || scanning) return;
  version++;
  scanning = true;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.textContent = "Scanning…";
  notice.hidden = false;
  notice.textContent = "Waiting for the office scanner…";
  let message;
  try {
    const response = await fetch(endpoint, { method: "POST", signal: AbortSignal.timeout(8_000) });
    const { jobId, error } = await response.json();
    if (!response.ok || !jobId) throw new Error(error ?? "Could not start a scan.");
    const deadline = Date.now() + 125_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const status = await read(jobId);
      if (status.result === "pending") continue;
      scanning = false;
      render(status, status.result === "complete" ? "Scan complete." : "The scan did not complete.");
      return;
    }
    message = "The scanner did not respond in time.";
  } catch (error) {
    message = error.message;
  } finally {
    scanning = false;
  }
  try {
    render(await read(), message);
  } catch {
    disable(message);
  }
});

window.addEventListener("focus", refresh);
document.addEventListener("visibilitychange", refresh);
window.addEventListener("online", refresh);
window.addEventListener("offline", () => {
  version++;
  disable("Connection lost. Showing the last successful scan.");
});
setInterval(refresh, 4000);
void refresh();
