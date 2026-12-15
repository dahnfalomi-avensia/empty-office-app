import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getScope, parseScope, resolveDeviceNames, scan, ScanError } from "./scanner.ts";
import type { NetworkScope } from "./scanner.ts";

const directory = join(process.cwd(), ".local");
const statePath = join(directory, "office-state.json");
const lockPath = join(directory, "baseline.lock");

export type DeviceDetails = {
  alias: string;
  connectionType: "unknown" | "wifi" | "wired";
};
export type DeviceDetailsEdit = DeviceDetails & { id: string };

type DeviceObservation = {
  ip: string;
  macSuffix: string;
  name: string | null;
  lastSeenAt: string;
};

type ScanResult = {
  scannedAt: string;
  failed: string[];
};

type OfficeState = {
  revision: string;
  key: string;
  coverage: NetworkScope[];
  baselineReady: boolean;
  filteredIds: string[];
  deviceDetails: Record<string, DeviceDetails>;
  history: Record<string, Record<string, DeviceObservation>>;
  lastScan: ScanResult | null;
  lastSuccessfulCount?: SuccessfulCount | null;
};

type LegacyBaseline = {
  adapter?: string;
  subnet: string;
  reference: string;
  key: string;
  devices: string[];
  deviceDetails?: Record<string, DeviceDetails>;
};

type LegacyHistory = NetworkScope & {
  key: string;
  scannedAt: string;
  devices: Record<string, DeviceObservation>;
};

type SuccessfulCount = { extraDeviceCount: number; scannedAt: string };

export type Reading = {
  extraDeviceCount: number | null;
  scannedAt: string;
  coverage: string[];
  unavailable: string[];
  lastSuccessful: SuccessfulCount | null;
};

export type FilterDevice = DeviceDetails & {
  id: string;
  ip: string | null;
  macSuffix: string | null;
  name: string | null;
  lastSeenAt: string | null;
  status: "online" | "offline" | "unknown";
  filtered: boolean;
};

export type DeviceList = {
  revision: string;
  devices: FilterDevice[];
  scannedAt: string | null;
  coverage: NetworkScope[];
  unavailable: string[];
};

function scopeId(scope: NetworkScope) {
  return `${scope.adapter.toLowerCase()}|${scope.subnet}`;
}

function deviceHash(key: string, mac: string) {
  return createHmac("sha256", Buffer.from(key, "hex")).update(mac).digest("hex");
}

export function countExtras(deviceIds: Iterable<string>, filteredIds: string[]) {
  const filtered = new Set(filteredIds);
  return [...deviceIds].filter((id) => !filtered.has(id)).length;
}

async function readLocalFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ScanError("The saved office data could not be read.");
  }
}

function defaultCoverage(): NetworkScope[] {
  try {
    const { adapter, subnet, reference } = getScope();
    return [{ adapter, subnet, reference }];
  } catch {
    return [];
  }
}

async function loadOfficeState(): Promise<OfficeState> {
  const stored = await readLocalFile<OfficeState>(statePath);
  if (stored) return stored;
  const [baseline, history] = await Promise.all([
    readLocalFile<LegacyBaseline>(join(directory, "baseline.json")),
    readLocalFile<LegacyHistory>(join(directory, "scan-history.json")),
  ]);
  const coverage = defaultCoverage();
  const key = baseline?.key ?? history?.key ?? randomBytes(32).toString("hex");
  const matchingHistory = history && history.key === key ? history : null;
  const activeHistory = matchingHistory && coverage.some((scope) =>
    scopeId(scope) === scopeId(matchingHistory) && scope.reference === matchingHistory.reference);
  return {
    revision: "",
    key,
    coverage,
    baselineReady: !!baseline,
    filteredIds: baseline?.devices ?? [],
    deviceDetails: baseline?.deviceDetails ?? {},
    history: matchingHistory ? { [scopeId(matchingHistory)]: matchingHistory.devices } : {},
    lastScan: activeHistory ? { scannedAt: matchingHistory.scannedAt, failed: [] } : null,
  };
}

async function saveOfficeState(state: OfficeState): Promise<OfficeState> {
  await mkdir(directory, { recursive: true });
  const lock = await open(lockPath, "wx").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new ScanError("Another change is being saved. Try again.");
    throw error;
  });
  const pending = `${statePath}-${randomUUID()}.tmp`;
  try {
    const stored = await readLocalFile<OfficeState>(statePath);
    if ((stored?.revision ?? "") !== state.revision) {
      throw new ScanError("The office data changed. Reload the page and try again.");
    }
    const updated = {
      ...state,
      revision: randomUUID(),
      lastSuccessfulCount: successfulCount(state) ?? state.lastSuccessfulCount ?? null,
    };
    await writeFile(pending, JSON.stringify(updated), { flag: "wx" });
    await rename(pending, statePath);
    return updated;
  } finally {
    await lock.close();
    await Promise.all([rm(pending, { force: true }), rm(lockPath, { force: true })]);
  }
}

type ScanTarget = NetworkScope & { alternateAdapters?: string[] };

async function collectNetworkDevices(coverage: ScanTarget[], options?: Parameters<typeof scan>[1]) {
  if (!coverage.length) throw new ScanError("Add a subnet and reference IP in Manage devices before scanning.");
  const failed: string[] = [];
  const completed = new Map<string, Map<string, string>>();
  let scannerMac: string | undefined;
  for (let offset = 0; offset < coverage.length; offset += 2) {
    options?.signal?.throwIfAborted();
    const batch = coverage.slice(offset, offset + 2);
    const results = await Promise.allSettled(batch.map((scope) =>
      scan({ ...parseScope(scope), alternateAdapters: scope.alternateAdapters }, options)));
    for (const [index, result] of results.entries()) {
      const id = scopeId(batch[index]);
      if (result.status === "fulfilled") {
        completed.set(id, result.value.devices);
        scannerMac ??= result.value.scannerMac;
      } else {
        failed.push(id);
      }
    }
  }
  return { failed, completed, scannerMac, scannedAt: new Date().toISOString() };
}

async function collectScan(state: OfficeState) {
  const { failed, completed, scannedAt } = await collectNetworkDevices(state.coverage);
  const ips = new Map<string, Set<string>>();
  for (const devices of completed.values()) {
    for (const [mac, ip] of devices) {
      const identities = ips.get(ip) ?? new Set<string>();
      identities.add(mac);
      ips.set(ip, identities);
    }
  }
  const names = await resolveDeviceNames([...ips].flatMap(([ip, identities]) => identities.size === 1 ? [ip] : []));
  const history = { ...state.history };
  const online = new Set<string>();
  for (const [id, devices] of completed) {
    const observations = { ...history[id] };
    for (const [mac, ip] of devices) {
      const deviceId = deviceHash(state.key, mac);
      const previous = observations[deviceId];
      observations[deviceId] = {
        ip, macSuffix: mac.slice(-8), lastSeenAt: scannedAt,
        name: names.get(ip) ?? (previous?.ip === ip ? previous.name : null),
      };
      online.add(deviceId);
    }
    history[id] = observations;
  }
  return {
    state: {
      ...state, history, lastScan: { scannedAt, failed },
    lastSuccessfulCount: successfulCount(state) ?? state.lastSuccessfulCount,
    },
    online,
  };
}

function lastObservations(state: OfficeState) {
  const latest = new Map<string, DeviceObservation>();
  for (const devices of Object.values(state.history)) {
    for (const [id, device] of Object.entries(devices)) {
      const saved = latest.get(id);
      if (!saved || device.lastSeenAt > saved.lastSeenAt) latest.set(id, device);
    }
  }
  return latest;
}

function unavailableNetworks(state: OfficeState) {
  return state.coverage.filter((scope) => state.lastScan?.failed.includes(scopeId(scope))).map((scope) => scope.subnet);
}

function successfulCount(state: OfficeState): SuccessfulCount | null {
  if (!state.baselineReady || !state.lastScan || state.lastScan.failed.length) return null;
  const online = [...lastObservations(state)].flatMap(
    ([id, device]) => device.lastSeenAt === state.lastScan?.scannedAt ? [id] : [],
  );
  return { extraDeviceCount: countExtras(online, state.filteredIds), scannedAt: state.lastScan.scannedAt };
}

function readingFor(state: OfficeState): Reading | null {
  if (!state.lastScan) return null;
  const unavailable = unavailableNetworks(state);
  if (!state.baselineReady && !unavailable.length) return null;
  const current = successfulCount(state);
  return {
    extraDeviceCount: current?.extraDeviceCount ?? null,
    scannedAt: state.lastScan.scannedAt,
    coverage: state.coverage.map((scope) => scope.subnet),
    unavailable,
    lastSuccessful: current ?? state.lastSuccessfulCount ?? null,
  };
}

export async function readLatestCount() {
  return readingFor(await loadOfficeState());
}

export async function readCoverage() {
  return (await loadOfficeState()).coverage;
}

export async function scanOffice() {
  const { state } = await collectScan(await loadOfficeState());
  return readingFor(await saveOfficeState(state));
}

export async function scanHostedOffice(coverage: ScanTarget[], key: string,
  { includeScanner = false, ...options }: NonNullable<Parameters<typeof scan>[1]> & { includeScanner?: boolean } = {},
) {
  const { failed, completed, scannerMac, scannedAt } = await collectNetworkDevices(coverage, options);
  const devices = new Map<string, { mac: string; subnets: Set<string> }>();
  const scannedSubnets = new Set<string>();
  for (const scope of coverage) {
    const rows = completed.get(scopeId(scope));
    if (!rows) continue;
    scannedSubnets.add(scope.subnet);
    for (const mac of rows.keys()) {
      const id = deviceHash(key, mac);
      const device = devices.get(id) ?? { mac, subnets: new Set<string>() };
      device.subnets.add(scope.subnet);
      devices.set(id, device);
    }
  }
  const scannerDeviceId = includeScanner && scannerMac ? deviceHash(key, scannerMac) : null;
  if (scannerDeviceId && scannerMac) devices.set(scannerDeviceId, { mac: scannerMac, subnets: scannedSubnets });
  return {
    scannedAt, ok: failed.length === 0 && (!includeScanner || !!scannerDeviceId),
    scannedSubnets: [...scannedSubnets],
    deviceIds: [...devices.keys()],
    macAddresses: Object.fromEntries([...devices].map(([id, { mac }]) => [id, mac])),
    deviceSubnets: Object.fromEntries([...devices].map(([id, { subnets }]) => [id, [...subnets]])),
    scannerDeviceId,
  };
}

export async function captureBaseline() {
  const { state, online } = await collectScan(await loadOfficeState());
  if (state.lastScan.failed.length) throw new ScanError("The baseline was not replaced because some networks could not be scanned.");
  await saveOfficeState({ ...state, baselineReady: true, filteredIds: [...online] });
  return online.size;
}

function adminList(state: OfficeState): DeviceList {
  const observed = lastObservations(state);
  const filtered = new Set(state.filteredIds);
  const unavailable = unavailableNetworks(state);
  const scannedAt = state.lastScan?.scannedAt ?? null;
  const ids = new Set([...observed.keys(), ...filtered, ...Object.keys(state.deviceDetails)]);
  const devices = [...ids].map((id): FilterDevice => {
    const device = observed.get(id);
    const details = state.deviceDetails[id];
    const status = scannedAt && device?.lastSeenAt === scannedAt
      ? "online"
      : scannedAt && !unavailable.length ? "offline" : "unknown";
    return {
      id, status, filtered: filtered.has(id),
      alias: details?.alias ?? "", connectionType: details?.connectionType ?? "unknown",
      ip: device?.ip ?? null, macSuffix: device?.macSuffix ?? null,
      name: device?.name ?? null, lastSeenAt: device?.lastSeenAt ?? null,
    };
  });
  devices.sort((left, right) =>
    Number(right.status === "online") - Number(left.status === "online") ||
    (left.ip ?? "").localeCompare(right.ip ?? "", "en", { numeric: true }),
  );
  return { revision: state.revision, devices, scannedAt, coverage: state.coverage, unavailable };
}

export async function readDeviceList() {
  return adminList(await loadOfficeState());
}

export async function exportHostedSettings() {
  const state = await loadOfficeState();
  const { coverage, scannedAt, devices } = adminList(state);
  return {
    key: state.key, coverage, scannedAt,
    devices: devices.map(({ id, alias, connectionType, filtered, lastSeenAt }) => ({
      id, alias, connectionType, filtered, lastSeenAt,
    })),
  };
}

export function updateFilteredDevices(saved: string[], visible: string[], selected: string[]) {
  const visibleIds = new Set(visible);
  if (selected.some((id) => !visibleIds.has(id))) {
    throw new ScanError("The selection contains a device outside this list.");
  }
  return [...new Set([...saved.filter((id) => !visibleIds.has(id)), ...selected])];
}

export function updateDeviceDetails(
  saved: Record<string, DeviceDetails> | undefined, visible: string[], edits: DeviceDetailsEdit[],
) {
  const details = { ...saved };
  const visibleIds = new Set(visible);
  for (const { id, alias, connectionType } of edits) {
    if (!visibleIds.has(id)) throw new ScanError("A device edit refers to a device outside this scan.");
    const trimmedAlias = alias.trim();
    if (trimmedAlias || connectionType !== "unknown") {
      details[id] = { alias: trimmedAlias, connectionType };
    } else {
      delete details[id];
    }
  }
  return details;
}

export async function saveDevice(revision: string, edit: DeviceDetailsEdit & { filtered: boolean }) {
  const state = await loadOfficeState();
  if (state.revision !== revision || !adminList(state).devices.some(({ id }) => id === edit.id)) {
    throw new ScanError("The device list changed. Reload the page before saving.");
  }
  return adminList(await saveOfficeState({
    ...state, baselineReady: true,
    filteredIds: updateFilteredDevices(state.filteredIds, [edit.id], edit.filtered ? [edit.id] : []),
    deviceDetails: updateDeviceDetails(state.deviceDetails, [edit.id], [edit]),
  }));
}

export async function saveCoverage(revision: string, scopes: NetworkScope[]) {
  const state = await loadOfficeState();
  if (state.revision !== revision) throw new ScanError("The office data changed. Reload the page before saving.");
  const coverage = scopes.map((scope) => {
    const { adapter, subnet, reference } = parseScope(scope);
    return { adapter, subnet, reference };
  });
  if (new Set(coverage.map(scopeId)).size !== coverage.length) {
    throw new ScanError("Each interface and subnet pair can be added once.");
  }
  if (JSON.stringify(state.coverage) === JSON.stringify(coverage)) return adminList(state);
  return adminList(await saveOfficeState({ ...state, coverage, lastScan: null, lastSuccessfulCount: null }));
}
