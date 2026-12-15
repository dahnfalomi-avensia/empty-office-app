const root = document.querySelector(".dashboard-card");
const button = root.querySelector("button");
const partialButton = root.querySelector("#scan-reachable");
const partialResult = root.querySelector("#reachable-scan-result");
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

function render({ reading, scannerOnline, scannerReady, scannerNeedsUpdate, canScan, canScanPartial, previous }, message) {
  button.disabled = !canScan || scanning;
  button.setAttribute("aria-busy", "false");
  button.textContent = reading ? "Re-scan whole office" : "Scan whole office";
  partialButton.disabled = !canScanPartial || scanning;
  partialButton.hidden = !canScanPartial;
  partialButton.setAttribute("aria-busy", "false");
  partialButton.textContent = "Scan reachable networks";
  badge.hidden = !(reading && previous);
  count.textContent = reading?.extraDeviceCount ?? "—";
  count.dataset.previous = String(!badge.hidden);
  count.setAttribute("aria-hidden", String(!reading));
  if (reading) {
    const time = document.createElement("time");
    time.dateTime = reading.scannedAt;
    time.textContent = new Date(reading.scannedAt).toLocaleString([], {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
    });
    footer.replaceChildren("Last whole-office scan ", time);
  }
  const availability = !scannerOnline ? "Scanner offline." :
    scannerNeedsUpdate ? "Update the Windows scanner app to include the scanner PC." :
    canScanPartial ? "Some office networks are unavailable. Only a partial scan is available." :
    !scannerReady ? "Scanner online. Waiting for the configured office network." :
    !canScan ? "Connect to the office network to scan." : "";
  notice.textContent = !scannerOnline ? availability : message ?? availability;
  notice.hidden = !notice.textContent;
}

function disable(message) {
  button.disabled = true;
  partialButton.disabled = true;
  partialButton.hidden = true;
  button.setAttribute("aria-busy", "false");
  button.textContent = footer.querySelector("time") ? "Re-scan whole office" : "Scan whole office";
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

async function scan(partial) {
  const activeButton = partial ? partialButton : button;
  if (activeButton.disabled || scanning) return;
  version++;
  scanning = true;
  button.disabled = true;
  partialButton.disabled = true;
  partialResult.hidden = true;
  activeButton.setAttribute("aria-busy", "true");
  activeButton.textContent = "Scanning…";
  notice.hidden = false;
  notice.textContent = "Waiting for the office scanner…";
  let message;
  try {
    const response = await fetch(partial ? endpoint + "?mode=partial" : endpoint, {
      method: "POST", signal: AbortSignal.timeout(8_000),
    });
    const { jobId, error } = await response.json();
    if (!response.ok || !jobId) throw new Error(error ?? "Could not start a scan.");
    const deadline = Date.now() + 125_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const status = await read(jobId);
      if (status.result === "pending") continue;
      scanning = false;
      if (status.partialReading) {
        const { extraDeviceCount, scannedAt, subnets } = status.partialReading;
        const time = new Date(scannedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        partialResult.textContent = `Partial scan at ${time}: ${extraDeviceCount} devices on ${subnets.join(", ")}.`;
        partialResult.hidden = false;
      }
      render(status, status.result === "complete" ? (partial ? undefined : "Whole-office scan complete.") :
        "The scan did not complete.");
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
}

button.addEventListener("click", () => void scan(false));
partialButton.addEventListener("click", () => void scan(true));

window.addEventListener("focus", refresh);
document.addEventListener("visibilitychange", refresh);
window.addEventListener("online", refresh);
window.addEventListener("offline", () => {
  version++;
  disable("Connection lost. Showing the last successful scan.");
});
setInterval(refresh, 60_000);
void refresh();
