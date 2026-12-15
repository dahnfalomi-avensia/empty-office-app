import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { readCoverage } from "./baseline.ts";
import { isDirectLocalRequest } from "./office-api.ts";
import { parseScope } from "./scanner.ts";
import type { NetworkScope } from "./scanner.ts";
import { numberFromIp } from "./network-scope.ts";

function isInRanges(address: string, configured: string) {
  const addressType = isIP(address);
  if (!addressType) return false;
  const ranges = new BlockList();
  for (const entry of configured.split(",")) {
    const range = entry.trim();
    if (isIP(range)) {
      ranges.addAddress(range, isIP(range) === 4 ? "ipv4" : "ipv6");
      continue;
    }
    const [network, prefix, extra] = range.split("/");
    const type = isIP(network);
    if (!type || extra !== undefined || !prefix || !/^\d{1,3}$/.test(prefix)) continue;
    const length = Number(prefix);
    if (length < 1 || length > (type === 4 ? 32 : 128)) continue;
    ranges.addSubnet(network, length, type === 4 ? "ipv4" : "ipv6");
  }
  return ranges.check(address, addressType === 4 ? "ipv4" : "ipv6");
}

export async function canRequestDashboardScan(request: Request) {
  if (!isDirectLocalRequest(request)) {
    return isInRanges(request.headers.get("cf-connecting-ip") ?? "", process.env.OFFICE_SCAN_CLIENT_RANGES ?? "");
  }

  return hasConnectedScanScope();
}

export function inspectScanCoverage(coverage: NetworkScope[], interfaces = networkInterfaces()) {
  const adapters = Object.entries(interfaces).flatMap(([name, addresses]) =>
    (addresses ?? []).flatMap(({ internal, family, cidr }) =>
      !internal && family === "IPv4" && cidr ? [{ name, cidr }] : []));
  const missing = coverage.filter((scope) => {
    const { network, last } = parseScope(scope);
    return !adapters.some(({ name, cidr }) => {
      if (name.toLowerCase() !== scope.adapter.toLowerCase()) return false;
      const [address, prefix] = cidr.split("/");
      const local = numberFromIp(address);
      const size = 2 ** (32 - Number(prefix));
      const start = local - local % size;
      return start <= network && last < start + size;
    });
  });
  return { adapters, missing };
}

export function selectHostedScanScopes(coverage: NetworkScope[], interfaces = networkInterfaces()) {
  const { adapters, missing } = inspectScanCoverage(coverage, interfaces);
  const disconnected = new Set(missing);
  const groups = new Map<string, NetworkScope[]>();
  for (const scope of coverage) {
    const normalized = parseScope(scope);
    const id = `${normalized.subnet}|${normalized.reference}`;
    const group = groups.get(id) ?? [];
    group.push(scope);
    groups.set(id, group);
  }
  const selected = [];
  const unavailable = [];
  for (const group of groups.values()) {
    const [active, ...alternatives] = group.filter((scope) => !disconnected.has(scope));
    if (active) {
      selected.push({ ...active, alternateAdapters: alternatives.map(({ adapter }) => adapter) });
    } else {
      unavailable.push({ subnet: group[0].subnet, adapters: group.map(({ adapter }) => adapter) });
    }
  }
  return { adapters, selected, unavailable };
}

export async function hasConnectedScanScope(coverage?: NetworkScope[]) {
  const configured = coverage ?? await readCoverage();
  return inspectScanCoverage(configured).missing.length < configured.length;
}
