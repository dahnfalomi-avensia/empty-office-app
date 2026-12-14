"use client";

import { useEffect, useState } from "react";
import type { Reading } from "../lib/baseline.ts";

type Status = "loading" | "idle" | "scanning" | "ready" | "expired" | "incomplete" | "error";
const freshForMs = 60_000;

function readingStatus(reading: Reading): Status {
  if (reading.unavailable.length) return "incomplete";
  return Date.now() - Date.parse(reading.scannedAt) < freshForMs ? "ready" : "expired";
}

function scanTime(value: string) {
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function ScanDashboard({ coverage, canManageDevices }: { coverage?: string; canManageDevices: boolean }) {
  const [reading, setReading] = useState<Reading>();
  const [status, setStatus] = useState<Status>("loading");
  const [error, setError] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [canScan, setCanScan] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let accessVersion = 0;
    async function loadReading(initial = false) {
      const version = ++accessVersion;
      try {
        const response = await fetch("/api/office/scan", { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (version === accessVersion) {
          setCanScan(response.headers.get("X-Office-Scan-Allowed") === "true");
        }
        if (!initial) return;
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.error);
        if (controller.signal.aborted) return;
        setReading(payload ?? undefined);
        setStatus(payload ? readingStatus(payload) : "idle");
      } catch (error) {
        if (controller.signal.aborted) return;
        if (version === accessVersion) setCanScan(false);
        if (!initial) return;
        setError(error instanceof Error ? error.message : "The last scan could not be loaded.");
        setStatus("error");
      }
    }
    const refreshAccess = () => void loadReading();
    const disableScan = () => {
      accessVersion++;
      setCanScan(false);
    };
    void loadReading(true);
    window.addEventListener("focus", refreshAccess);
    window.addEventListener("online", refreshAccess);
    window.addEventListener("offline", disableScan);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refreshAccess);
      window.removeEventListener("online", refreshAccess);
      window.removeEventListener("offline", disableScan);
    };
  }, []);

  useEffect(() => {
    if (!reading || status !== "ready") return;
    const remaining = Math.max(0, Date.parse(reading.scannedAt) + freshForMs - Date.now());
    const timeout = window.setTimeout(() => setStatus("expired"), remaining);
    return () => window.clearTimeout(timeout);
  }, [reading, status]);

  async function scan() {
    if (!canScan) return;
    setAttempted(true);
    setStatus("scanning");
    try {
      const response = await fetch("/api/office/scan", { method: "POST" });
      if (response.status === 403) {
        setCanScan(false);
        setStatus(reading ? readingStatus(reading) : "idle");
        return;
      }
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Try scanning again.");
      setReading(payload);
      setStatus(readingStatus(payload));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Try scanning again.");
      setStatus("error");
    }
  }

  const statusMessage = {
    loading: "Loading the last scan…",
    idle: "Scan the office network for a reading.",
    scanning: "Scanning the office network…",
    ready: "Scan complete.",
    expired: "Re-scan for a fresh count.",
    incomplete: `Scan incomplete. Unavailable subnets ${reading?.unavailable.join(", ")}.`,
    error: error,
  }[status];
  const coverageText = reading?.coverage.join(" · ") || coverage || "Office network setup required";
  const currentCount = status === "ready" ? reading?.extraDeviceCount : null;
  const previousCount = currentCount == null ? reading?.lastSuccessful : null;
  const displayedCount = currentCount ?? previousCount?.extraDeviceCount;
  const footerTime = previousCount?.scannedAt ?? reading?.scannedAt;
  const footerLabel = previousCount ? "Last successful scan" : reading?.unavailable.length ? "Last attempt" : "Last scan";

  return (
    <main className="page">
      <section className="card dashboard-card" aria-labelledby="title">
        <header>
          <h1 id="title">Empty Office</h1>
        </header>
        <div className="reading" aria-live="polite" aria-atomic="true">
          <div className="count-display">
            <span className="device-icon" aria-hidden="true"><span /></span>
            <div className="number" data-previous={!!previousCount} aria-hidden={displayedCount == null}>{displayedCount ?? "—"}</div>
          </div>
          <div className="label">Devices detected</div>
          {previousCount && <span className="previous-count-label">Previous scan</span>}
          <p className={status === "idle" || status === "ready" ? "visually-hidden" : "status"} data-error={status === "error" || status === "incomplete"}>
            {statusMessage}
          </p>
        </div>
        <button type="button" onClick={scan} disabled={!canScan || status === "loading" || status === "scanning"}
          aria-describedby={!canScan && status !== "loading" ? "scan-access-note" : undefined}>
          {status === "scanning" ? "Scanning…" : reading || attempted ? "Re-scan" : "Scan now"}
        </button>
        {!canScan && status !== "loading" && (
          <p id="scan-access-note" className="status">Connect to the office network to scan.</p>
        )}
        <p className="note">
          Filtered devices are excluded. Compare this count with your own connected devices. Sleeping or disconnected devices can be missed.
        </p>
        <footer className="dashboard-footer">
          <div className="scan-details">
            <p className="scan-detail">
              <span className="clock-icon" aria-hidden="true" />
              <span>{footerTime ? <>{footerLabel} <time dateTime={footerTime}>{scanTime(footerTime)}</time></> : "No scan yet"}</span>
            </p>
            <p className="scan-detail">
              {/^(?:Wi-Fi|WLAN)\b/i.test(coverage ?? "") && <span className="wifi-icon" aria-hidden="true" />}
              <span>{coverageText}</span>
            </p>
          </div>
          {canManageDevices && <p className="settings-link"><a href="/admin">Manage devices</a></p>}
        </footer>
      </section>
    </main>
  );
}
