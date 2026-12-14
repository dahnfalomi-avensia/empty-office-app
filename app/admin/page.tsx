"use client";

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { DeviceList, FilterDevice } from "../../lib/baseline.ts";
import type { NetworkScope } from "../../lib/scanner.ts";
import { CoverageSettings } from "./coverage-settings";

const deviceViews = ["All devices", "Filtered", "Offline", "Older than 24 hours"] as const;
const oneDayMs = 86_400_000;
const connectionNames = { unknown: "Unknown", wifi: "Wi-Fi", wired: "Wired (LAN)" };
const statusNames = { unknown: "Status unknown", online: "Online", offline: "Offline" };

function dateTime(value: string) {
  return new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function AdminPage() {
  const [list, setList] = useState<DeviceList>();
  const [view, setView] = useState<(typeof deviceViews)[number]>("All devices");
  const [edit, setEdit] = useState<FilterDevice>();
  const [working, setWorking] = useState<"load" | "scan" | "save" | "coverage" | undefined>("load");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function loadDevices() {
      try {
        const response = await fetch("/api/admin/devices", { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        if (!controller.signal.aborted) setList(result);
      } catch (error) {
        if (controller.signal.aborted) return;
        setFailed(true);
        setMessage(error instanceof Error ? error.message : "The device list could not be loaded.");
      } finally {
        if (!controller.signal.aborted) setWorking(undefined);
      }
    }
    void loadDevices();
    return () => controller.abort();
  }, []);

  async function scanDevices() {
    setWorking("scan");
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch("/api/admin/devices", { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setList(result);
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "The scan could not be completed.");
    } finally {
      setWorking(undefined);
    }
  }

  async function saveDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!list || !edit) return;
    setWorking("save");
    setMessage("");
    setFailed(false);
    try {
      const { id, alias, connectionType, filtered } = edit;
      const response = await fetch("/api/admin/devices", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: list.revision, device: { id, alias, connectionType, filtered } }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setList(result);
      setEdit(undefined);
      setMessage("Device settings saved.");
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "The device settings could not be saved.");
    } finally {
      setWorking(undefined);
    }
  }

  async function saveCoverage(coverage: NetworkScope[]) {
    if (!list) return false;
    setWorking("coverage");
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch("/api/admin/coverage", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: list.revision, coverage }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setList(result);
      setMessage("Coverage saved. Scan again to check these networks.");
      return true;
    } catch (error) {
      setFailed(true);
      setMessage(error instanceof Error ? error.message : "Coverage could not be saved.");
      return false;
    } finally {
      setWorking(undefined);
    }
  }

  const olderThan = Date.now() - oneDayMs;
  const devicesByView = {
    "All devices": () => true,
    Filtered: (device: FilterDevice) => device.filtered,
    Offline: (device: FilterDevice) => device.status === "offline",
    "Older than 24 hours": (device: FilterDevice) =>
      !!device.lastSeenAt && Date.parse(device.lastSeenAt) < olderThan,
  };
  const devices = list?.devices.filter(devicesByView[view]) ?? [];

  return (
    <main className="page admin-page">
      <section className="card admin-card" aria-labelledby="title">
        <a href="/" className="back-link"><span aria-hidden="true">←</span> Back to Empty Office</a>
        <header>
          <h1 id="title">Manage devices</h1>
          <p>Status comes from the last scan. Devices marked offline may be sleeping or disconnected.</p>
        </header>
        <div className="admin-actions">
          <button type="button" onClick={scanDevices} disabled={!!working || !!edit || !list?.coverage.length}>
            {working === "scan" ? "Scanning…" : list?.scannedAt ? "Re-scan devices" : "Scan devices"}
          </button>
          {list?.scannedAt && <p className="timestamp">Last scan <time dateTime={list.scannedAt}>{dateTime(list.scannedAt)}</time></p>}
        </div>
        <p className="status" data-error={failed} role="status">
          {message || (working === "load" ? "Loading saved devices…" : "")}
        </p>
        {list && (
          <>
            {list.unavailable.length > 0 && (
              <p className="status" data-error="true">Scan incomplete. Unavailable subnets {list.unavailable.join(", ")}.</p>
            )}
            <CoverageSettings coverage={list.coverage} disabled={!!working || !!edit} onSave={saveCoverage} />
            <div className="device-tabs" role="group" aria-label="Filter device list">
              {deviceViews.map((item) => (
                <button key={item} type="button" aria-pressed={item === view} disabled={!!edit} onClick={() => setView(item)}>
                  {item}
                </button>
              ))}
            </div>
            {devices.length === 0 && <p className="note">{list.devices.length ? "No devices in this view." : "No devices saved yet."}</p>}
            {devices.length > 0 && (
              <ul className="device-filters" aria-label={view}>
                {devices.map((device) => {
                  const title = device.alias || device.name || device.ip || `Saved device ${device.id.slice(0, 8)}`;
                  return (
                    <li key={device.id}>
                      <div className="device-summary">
                        <span>
                          <strong>{title}</strong>
                          <small>{[
                            device.name !== title ? device.name : null, device.ip !== title ? device.ip : null,
                            device.macSuffix ? `MAC ending ${device.macSuffix}` : null,
                            connectionNames[device.connectionType],
                          ].filter(Boolean).join(" · ")}</small>
                          {device.lastSeenAt && (
                            <small>Last seen <time dateTime={device.lastSeenAt}>{dateTime(device.lastSeenAt)}</time></small>
                          )}
                        </span>
                        <div className="device-row-actions">
                          <span className="device-status" data-status={device.status}>{statusNames[device.status]}</span>
                          {device.filtered && <span className="device-status">Filtered</span>}
                          <button
                            type="button" className="device-edit-button" aria-label={`Edit ${title}`}
                            aria-expanded={edit?.id === device.id} disabled={!!working || !!edit}
                            onClick={() => setEdit(device)}
                          >
                            <span aria-hidden="true">✎</span>
                          </button>
                        </div>
                      </div>
                      {edit?.id === device.id && (
                        <form className="device-edit-form" onSubmit={saveDevice}>
                          <div className="device-editors">
                            <label>
                              Alias
                              <input autoFocus value={edit.alias} maxLength={80} disabled={!!working}
                                onChange={(event) => setEdit({ ...edit, alias: event.target.value })} />
                            </label>
                            <label>
                              Connection type
                              <select value={edit.connectionType} disabled={!!working}
                                onChange={(event) => setEdit({ ...edit, connectionType: event.target.value as FilterDevice["connectionType"] })}>
                                <option value="unknown">Unknown</option>
                                <option value="wifi">Wi-Fi</option>
                                <option value="wired">Wired (LAN)</option>
                              </select>
                            </label>
                          </div>
                          <label className="filter-control">
                            <input type="checkbox" checked={edit.filtered} disabled={!!working}
                              onChange={(event) => setEdit({ ...edit, filtered: event.target.checked })} />
                            Filter out of the count
                          </label>
                          <div className="admin-actions">
                            <button type="submit" disabled={!!working}>{working === "save" ? "Saving…" : "Save changes"}</button>
                            <button type="button" className="button-secondary" disabled={!!working} onClick={() => setEdit(undefined)}>Cancel</button>
                          </div>
                        </form>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>
    </main>
  );
}
