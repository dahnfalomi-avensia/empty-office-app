import { parseScope } from "../lib/network-scope.ts";

const digest = /^[a-f0-9]{64}$/;
const macPattern = /^[0-9a-f]{2}(?:-[0-9a-f]{2}){5}$/i;
const connectionTypes = new Set(["unknown", "wifi", "wired"]);
const empty = {
  revision: null, scanRevision: null, key: null, coverage: [], details: {}, devices: {},
  scannedAt: null, includeScanner: false,
};

export function getSettings(storage) {
  return storage.get("settings") ?? structuredClone(empty);
}

function freshKey() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function settingsForScanner(settings) {
  return {
    revision: settings.scanRevision, key: settings.key, coverage: settings.coverage,
    includeScanner: settings.includeScanner === true,
  };
}

function validDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function coverageFrom(scopes) {
  if (!Array.isArray(scopes)) throw new Error("Enter the scan coverage.");
  const coverage = scopes.map((scope) => {
    if (!scope || typeof scope.adapter !== "string" || typeof scope.subnet !== "string" ||
      typeof scope.reference !== "string" || scope.adapter.length > 120) {
      throw new Error("Enter a Windows interface, a subnet, and a reference IP for every row.");
    }
    const { adapter, subnet, reference } = parseScope(scope);
    return { adapter, subnet, reference };
  });
  if (new Set(coverage.map(({ adapter, subnet }) => adapter.toLowerCase() + "|" + subnet)).size !== coverage.length) {
    throw new Error("Each Windows interface and subnet can be added once.");
  }
  return coverage;
}

function detailFrom(detail) {
  if (!detail || typeof detail.alias !== "string" || detail.alias.length > 100 ||
    !connectionTypes.has(detail.connectionType) || typeof detail.filtered !== "boolean") {
    throw new Error("Enter an alias of up to 100 characters and a valid connection type.");
  }
  return { alias: detail.alias.trim(), connectionType: detail.connectionType, filtered: detail.filtered };
}

export function adminView(settings, snapshots) {
  const ids = new Set([...Object.keys(settings.devices), ...Object.keys(settings.details)]);
  const latest = snapshots && new Map();
  for (const [subnet, { ids, scannerId }] of Object.entries(snapshots ?? {})) {
    for (const id of scannerId ? [...ids, scannerId] : ids) {
      const seen = latest.get(id) ?? [];
      seen.push(subnet);
      latest.set(id, seen);
    }
  }
  return {
    revision: settings.revision, coverage: settings.coverage, scannedAt: settings.scannedAt,
    networkLabels: settings.networkLabels ?? {},
    includeScanner: settings.includeScanner === true,
    devices: [...ids].map((id) => {
      const lastSeenAt = settings.devices[id] ?? null;
      const seenOn = settings.deviceSubnets?.[id] ?? [];
      const status = latest
        ? latest.has(id) ? "online" : seenOn.length && seenOn.every((subnet) => snapshots[subnet]) ? "offline" : "unknown"
        : lastSeenAt && settings.scannedAt
        ? lastSeenAt === settings.scannedAt ? "online" : "offline"
        : "unknown";
      return {
        id, lastSeenAt, status, macAddress: settings.macAddresses?.[id] ?? null,
        subnets: latest?.get(id) ?? seenOn,
        isScanner: id === settings.scannerDeviceId,
        ...(settings.details[id] ?? { alias: "", connectionType: "unknown", filtered: false }),
      };
    }),
  };
}

export function changeSettings(settings, change) {
  const next = { ...settings, revision: crypto.randomUUID() };
  if ("coverage" in change) {
    next.coverage = coverageFrom(change.coverage);
    const labels = change.networkLabels ?? settings.networkLabels ?? {};
    if (typeof labels !== "object" || Array.isArray(labels) ||
        Object.values(labels).some((label) => typeof label !== "string" || label.trim().length > 80)) {
      throw new Error("Enter network labels of up to 80 characters.");
    }
    const subnets = [...new Set(next.coverage.map(({ subnet }) => subnet))];
    next.networkLabels = Object.fromEntries(subnets.flatMap((subnet) =>
      typeof labels[subnet] === "string" && labels[subnet].trim() ? [[subnet, labels[subnet].trim()]] : []));
    if ("includeScanner" in change) {
      if (typeof change.includeScanner !== "boolean") throw new Error("Choose whether to include the scanner PC.");
      next.includeScanner = change.includeScanner;
      if (next.includeScanner !== (settings.includeScanner === true)) next.scanRevision = next.revision;
    }
    if (JSON.stringify(next.coverage) !== JSON.stringify(settings.coverage)) {
      next.scanRevision = next.revision;
      next.scannedAt = null;
    }
  } else {
    const id = change.device?.id;
    if (typeof id !== "string" || !digest.test(id) ||
      (!Object.hasOwn(settings.devices, id) && !Object.hasOwn(settings.details, id))) {
      throw new Error("This device is no longer available.");
    }
    const details = detailFrom(change.device);
    next.details = { ...settings.details, [id]: details };
    if (details.filtered !== (settings.details[id]?.filtered ?? false)) next.scanRevision = next.revision;
  }
  next.scanRevision ??= next.revision;
  next.key ??= freshKey();
  return next;
}

export function importSettings(seed) {
  if (typeof seed?.key !== "string" || !digest.test(seed.key) || !Array.isArray(seed.devices)) {
    throw new Error("Invalid scanner data.");
  }
  const revision = crypto.randomUUID();
  const next = { ...empty, revision, scanRevision: revision, key: seed.key, coverage: coverageFrom(seed.coverage) };
  next.details = {};
  next.devices = {};
  next.scannedAt = validDate(seed.scannedAt) ? seed.scannedAt : null;
  for (const device of seed.devices) {
    if (typeof device?.id !== "string" || !digest.test(device.id)) throw new Error("Invalid saved device.");
    const detail = detailFrom(device);
    if (detail.alias || detail.filtered || detail.connectionType !== "unknown") next.details[device.id] = detail;
    if (validDate(device.lastSeenAt)) next.devices[device.id] = device.lastSeenAt;
  }
  return next;
}

export function scanNetworkKeys(settings) {
  const references = new Map();
  for (const { subnet, reference } of settings.coverage) {
    if (!references.has(subnet)) references.set(subnet, new Set());
    references.get(subnet).add(reference);
  }
  return new Map([...references].map(([subnet, refs]) => [subnet, [...refs].sort().join(",")]));
}

export function savedScanSnapshots(networkKeys, snapshots) {
  if (!snapshots) return null;
  return Object.fromEntries([...networkKeys].flatMap(([subnet, key]) =>
    snapshots[subnet]?.key === key ? [[subnet, snapshots[subnet]]] : []));
}

export function summarizeScanSnapshots(settings, snapshots) {
  const ids = new Set();
  const scannerIds = new Set();
  let scannedAt = null;
  for (const snapshot of Object.values(snapshots)) {
    for (const id of snapshot.ids) ids.add(id);
    if (snapshot.scannerId) scannerIds.add(snapshot.scannerId);
    if (!scannedAt || Date.parse(snapshot.scannedAt) > Date.parse(scannedAt)) scannedAt = snapshot.scannedAt;
  }
  for (const id of scannerIds) ids.delete(id);
  const count = [...ids].filter((id) => !settings.details[id]?.filtered).length;
  const scannerCount = settings.includeScanner && [...scannerIds].some((id) => !settings.details[id]?.filtered) ? 1 : 0;
  return scannedAt ? { extraDeviceCount: count + scannerCount, scannedAt } : null;
}

export function completeScan(settings, result, networkKeys, targets) {
  if (!validDate(result.scannedAt) || !Array.isArray(result.deviceIds) ||
    !result.deviceIds.every((id) => typeof id === "string" && digest.test(id))) return null;
  const reportedIds = [...new Set(result.deviceIds)];
  const reportedScanner = typeof result.scannerDeviceId === "string" && reportedIds.includes(result.scannerDeviceId)
    ? result.scannerDeviceId : null;
  const scannerDeviceId = settings.includeScanner === true ? reportedScanner : null;
  if (settings.includeScanner === true && !scannerDeviceId) return null;
  const ids = scannerDeviceId ? reportedIds : reportedIds.filter((id) => id !== reportedScanner);
  const observedMacs = {};
  const observedSubnets = {};
  const scannedSubnets = targets ?? [...networkKeys.keys()];
  const allowed = new Set(scannedSubnets);
  if (targets && (!Array.isArray(result.scannedSubnets) ||
      result.scannedSubnets.length !== allowed.size ||
      new Set(result.scannedSubnets).size !== allowed.size ||
      result.scannedSubnets.some((subnet) => !allowed.has(subnet)))) return null;
  for (const id of ids) {
    const mac = result.macAddresses?.[id];
    if (typeof mac === "string" && macPattern.test(mac)) {
      observedMacs[id] = mac.replaceAll("-", ":").toUpperCase();
    }
    const subnets = result.deviceSubnets?.[id];
    if (Array.isArray(subnets)) {
      const verified = [...new Set(subnets.filter((subnet) => allowed.has(subnet)))];
      if (verified.length) observedSubnets[id] = verified;
    }
  }
  const counted = ids.filter((id) => !settings.details[id]?.filtered);
  const mapped = result.deviceSubnets && ids.every((id) => observedSubnets[id]?.length);
  if (targets && !mapped) return null;
  const snapshots = mapped ? Object.fromEntries(scannedSubnets.map((subnet) => [subnet, {
    key: networkKeys.get(subnet),
    scannedAt: result.scannedAt,
    ids: ids.filter((id) => id !== scannerDeviceId && observedSubnets[id].includes(subnet)),
    scannerId: scannerDeviceId && observedSubnets[scannerDeviceId].includes(subnet) ? scannerDeviceId : null,
  }])) : null;
  return {
    settings: {
      ...settings,
      revision: crypto.randomUUID(),
      scannedAt: result.scannedAt,
      scannerDeviceId,
      devices: { ...settings.devices, ...Object.fromEntries(ids.map((id) => [id, result.scannedAt])) },
      macAddresses: { ...settings.macAddresses, ...observedMacs },
      deviceSubnets: { ...settings.deviceSubnets, ...observedSubnets },
    },
    reading: {
      extraDeviceCount: counted.length,
      scannedAt: result.scannedAt,
    },
    snapshots,
  };
}
