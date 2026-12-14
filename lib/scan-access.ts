import { BlockList, isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { readCoverage } from "./baseline.ts";
import { isDirectLocalRequest } from "./office-api.ts";
import { parseScope } from "./scanner.ts";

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

  const interfaces = Object.entries(networkInterfaces());
  return (await readCoverage()).some((scope) => {
    const addresses = interfaces.find(([name]) => name.toLowerCase() === scope.adapter.toLowerCase())?.[1];
    if (!addresses) return false;
    const { network, last } = parseScope(scope);
    return addresses.some(({ address, family, internal, cidr }) => {
      if (internal || family !== "IPv4" || !cidr) return false;
      const prefix = Number(cidr.split("/")[1]);
      const local = address.split(".").reduce((sum, octet) => sum * 256 + Number(octet), 0);
      const size = 2 ** (32 - prefix);
      const start = local - local % size;
      return start <= network && last < start + size;
    });
  });
}
