export class ScanError extends Error {}

export type NetworkScope = {
  adapter: string;
  subnet: string;
  reference: string;
};

export function numberFromIp(ip: string) {
  return ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

function isIPv4(ip: string) {
  const octets = ip.split(".");
  return octets.length === 4 && octets.every((octet) => /^(?:0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255);
}

export function ipv4Network(cidr: string) {
  const match = cidr.match(/^([^/]+)\/(\d{1,2})$/);
  if (!match || !isIPv4(match[1])) return null;
  const prefix = Number(match[2]);
  if (prefix < 1 || prefix > 32) return null;
  const size = 2 ** (32 - prefix);
  const network = Math.floor(numberFromIp(match[1]) / size) * size;
  const address = [24, 16, 8, 0].map((bits) => (network >>> bits) & 255).join(".");
  return { subnet: `${address}/${prefix}`, canAdd: prefix >= 22 && prefix <= 30 };
}

export function parseScope({ adapter, subnet, reference }: NetworkScope) {
  adapter = adapter.trim();
  subnet = subnet.trim();
  reference = reference.trim();
  const match = subnet.match(/^([^/]+)\/(\d{2})$/);
  const address = match?.[1];
  const prefix = Number(match?.[2]);
  if (!adapter || !address || !isIPv4(address) || prefix < 22 || prefix > 30 || !isIPv4(reference)) {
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
