import { execFile } from "node:child_process";
import { Resolver } from "node:dns/promises";
import { isIPv4 } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export class ScanError extends Error {}

export type NetworkScope = {
  adapter: string;
  subnet: string;
  reference: string;
};

function numberFromIp(ip: string) {
  return ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

export function getScope(env: Record<string, string | undefined> = process.env) {
  return parseScope({
    adapter: env.OFFICE_INTERFACE ?? "",
    subnet: env.OFFICE_SUBNET ?? "",
    reference: env.OFFICE_REFERENCE_IP ?? "",
  });
}

export function parseScope(values: NetworkScope) {
  const adapter = values.adapter.trim();
  const subnet = values.subnet.trim();
  const reference = values.reference.trim();
  const match = subnet.match(/^([^/]+)\/(\d{2})$/);
  const address = match?.[1];
  const prefix = Number(match?.[2]);

  if (!adapter || !subnet || !address || !isIPv4(address) || prefix < 22 || prefix > 30 ||
      !reference || !isIPv4(reference)) {
    throw new ScanError("Enter a Windows interface, an IPv4 subnet (/22 through /30), and a reference IP.");
  }

  const network = numberFromIp(address);
  const size = 2 ** (32 - prefix);
  const last = network + size - 1;
  const referenceNumber = numberFromIp(reference);
  if (network % size !== 0 || referenceNumber <= network || referenceNumber >= last) {
    throw new ScanError("Use the network address for the subnet and a usable reference IP inside it.");
  }

  return { adapter, subnet, network, last, reference };
}

export function readReachableDevices(
  lines: string[], localIps: string[], scope: ReturnType<typeof getScope>,
) {
  const devices = new Map<string, string>();
  let referenceSeen = false;
  for (const line of lines) {
    const row = line.trim().match(/^(\S+)\s+([\da-f]{2}(?:-[\da-f]{2}){5})\s+Reachable$/i);
    if (!row) continue;
    const [, ip, rawMac] = row;
    if (!isIPv4(ip) || localIps.includes(ip)) continue;
    const address = numberFromIp(ip);
    if (address <= scope.network || address >= scope.last) continue;
    const mac = rawMac.toLowerCase();
    if (mac === "00-00-00-00-00-00" || (parseInt(mac.slice(0, 2), 16) & 1) !== 0) continue;
    if (ip === scope.reference) referenceSeen = true;
    devices.set(mac, devices.get(mac) ?? ip);
  }
  if (!referenceSeen) {
    throw new ScanError("The reference device could not be verified. Check your network connection and scanner settings.");
  }
  return devices;
}

export async function runWindowsScanner(args: string[] = [], env = process.env) {
  if (process.platform !== "win32") {
    throw new ScanError("The scanner requires Windows.");
  }
  return run("powershell.exe", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
    "-File", join(process.cwd(), "lib", "windows-neighbors.ps1"), ...args,
  ], { env, timeout: 25_000, windowsHide: true });
}

export async function scan(scope: ReturnType<typeof getScope>) {
  let stdout: string;
  try {
    ({ stdout } = await runWindowsScanner([], {
      ...process.env,
      OFFICE_INTERFACE: scope.adapter,
      OFFICE_SCAN_NETWORK: String(scope.network),
      OFFICE_SCAN_LAST: String(scope.last),
    }));
  } catch (error) {
    if (error instanceof ScanError) throw error;
    throw new ScanError("Windows could not complete the scan. Check that the configured network interface is connected.");
  }
  const { interfaceId, localIps, neighbors } = JSON.parse(stdout) as {
    interfaceId: string;
    localIps: string[];
    neighbors: string[];
  };
  return {
    interfaceId,
    devices: readReachableDevices(neighbors, localIps, scope),
    scannedAt: new Date().toISOString(),
  };
}

export async function resolveDeviceNames(ips: string[]) {
  const resolver = new Resolver({ timeout: 750, tries: 1 });
  const names = new Map<string, string>();
  let next = 0;
  let expired = false;
  const deadline = setTimeout(() => {
    expired = true;
    resolver.cancel();
  }, 2000);

  async function resolveBatch() {
    while (!expired && next < ips.length) {
      const ip = ips[next++];
      const [record] = await resolver.reverse(ip).catch(() => []);
      const name = record?.replace(/\.$/, "").trim();
      if (name && !isIPv4(name)) names.set(ip, name);
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(ips.length, 16) }, resolveBatch));
    return names;
  } finally {
    clearTimeout(deadline);
  }
}
