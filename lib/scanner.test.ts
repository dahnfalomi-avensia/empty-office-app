import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { countExtras, scanHostedOffice, updateDeviceDetails, updateFilteredDevices } from "./baseline.ts";
import { getScope, readReachableDevices } from "./scanner.ts";
import { selectHostedScanScopes } from "./scan-access.ts";
import { ipv4Network } from "./network-scope.ts";
import type { NetworkInterfaceInfoIPv4 } from "node:os";

const settings = {
  OFFICE_INTERFACE: "Wi-Fi",
  OFFICE_SUBNET: "192.168.0.0/24",
  OFFICE_REFERENCE_IP: "192.168.0.1",
};
const scope = getScope(settings);
const router = "00-11-22-33-44-55";

test("discovered networks omit the scanner host address and flag unsupported coverage sizes", () => {
  assert.deepEqual(ipv4Network("192.168.254.121/24"), { subnet: "192.168.254.0/24", canAdd: true });
  assert.deepEqual(ipv4Network("10.11.23.149/22"), { subnet: "10.11.20.0/22", canAdd: true });
  assert.deepEqual(ipv4Network("10.4.1.100/16"), { subnet: "10.4.0.0/16", canAdd: false });
  assert.equal(ipv4Network("192.168.300.1/24"), null);
  assert.equal(ipv4Network("fe80::1/64"), null);
});

test("the hosted scanner records each subnet where a device is detected", {
  skip: process.platform !== "win32",
}, async () => {
  const folder = await mkdtemp(join(tmpdir(), "empty-office-test-"));
  const scriptPath = join(folder, "neighbors.ps1");
  const work = { adapter: "Wi-Fi", subnet: "192.168.254.0/24", reference: "192.168.254.254" };
  const guest = { adapter: "Ethernet", subnet: "192.168.0.0/24", reference: "192.168.0.1" };
  try {
    await writeFile(scriptPath, `
if ($env:OFFICE_INTERFACE -eq 'Wi-Fi') {
  '{"neighbors":["192.168.254.254 00-11-22-33-44-55 Reachable","192.168.254.9 02-11-22-33-44-55 Reachable"],"localIps":[]}'
} else {
  '{"neighbors":["192.168.0.1 00-11-22-33-44-55 Reachable","192.168.0.8 04-11-22-33-44-55 Reachable"],"localIps":[]}'
}
`);
    const result = await scanHostedOffice([work, guest], "a".repeat(64), { scriptPath });
    assert.equal(result.ok, true);
    assert.deepEqual(result.scannedSubnets, [work.subnet, guest.subnet]);
    assert.equal(result.deviceIds.length, 3);
    assert.deepEqual(Object.fromEntries(result.deviceIds.map((id) => [result.macAddresses[id], result.deviceSubnets[id]])), {
      "00-11-22-33-44-55": [work.subnet, guest.subnet],
      "02-11-22-33-44-55": [work.subnet],
      "04-11-22-33-44-55": [guest.subnet],
    });
  } finally {
    await rm(scriptPath, { force: true });
    await rmdir(folder);
  }
});
test("counts reachable devices once and ignores stale, scanner and off-subnet entries", () => {
  const devices = readReachableDevices([
    `192.168.0.1   ${router}   Reachable`,
    "192.168.0.2   02-AA-BB-CC-DD-EE   Reachable",
    "192.168.0.3   02-aa-bb-cc-dd-ee   Reachable",
    "192.168.0.4   00-aa-bb-cc-dd-44   Stale",
    "192.168.0.5   00-aa-bb-cc-dd-55   Reachable",
    "192.168.1.1   00-aa-bb-cc-dd-66   Reachable",
    "192.168.0.255 ff-ff-ff-ff-ff-ff   Reachable",
  ], ["192.168.0.5"], scope);
  assert.deepEqual([...devices], [[router, "192.168.0.1"], ["02-aa-bb-cc-dd-ee", "192.168.0.2"]]);

  assert.equal(countExtras(devices.keys(), [router]), 1);
});

test("fails closed when the reference is stale or absent", () => {
  assert.throws(
    () => readReachableDevices([`192.168.0.1 ${router} Stale`], [], scope),
    /reference device could not be verified/,
  );
});

test("requires aligned IPv4 subnet and an on-link reference", () => {
  assert.throws(() => getScope({ ...settings, OFFICE_SUBNET: "192.168.0.1/24" }), /network address/);
  assert.throws(() => getScope({ ...settings, OFFICE_REFERENCE_IP: "192.168.0.255" }), /usable reference IP/);
});

test("uses either configured adapter for the same network and visits that network once", () => {
  const wifi = { adapter: "Wi-Fi", subnet: "192.168.0.0/24", reference: "192.168.0.1" };
  const wired = { ...wifi, adapter: "Ethernet" };
  const other = { adapter: "Ethernet 2", subnet: "10.0.0.0/24", reference: "10.0.0.1" };
  function adapter(address: string): NetworkInterfaceInfoIPv4 {
    return { address, cidr: `${address}/24`, family: "IPv4", internal: false, mac: "", netmask: "255.255.255.0" };
  }
  const ethernetOnly = { Ethernet: [adapter("192.168.0.20")] };
  assert.deepEqual(selectHostedScanScopes([wifi, wired], ethernetOnly).selected, [
    { ...wired, alternateAdapters: [] },
  ]);
  const wifiOnly = { "Wi-Fi": [adapter("192.168.0.21")] };
  assert.deepEqual(selectHostedScanScopes([wifi, wired], wifiOnly).selected, [
    { ...wifi, alternateAdapters: [] },
  ]);
  const both = { ...ethernetOnly, ...wifiOnly };
  assert.deepEqual(selectHostedScanScopes([wifi, wired, other], both), {
    adapters: [{ name: "Ethernet", cidr: "192.168.0.20/24" }, { name: "Wi-Fi", cidr: "192.168.0.21/24" }],
    selected: [{ ...wifi, alternateAdapters: ["Ethernet"] }],
    unavailable: [{ subnet: "10.0.0.0/24", adapters: ["Ethernet 2"] }],
  });
});

test("updates visible selections, preserves offline filters, and rejects unknown devices", () => {
  const saved = ["printer", "offline"];
  const visible = ["printer", "router", "phone"];
  assert.deepEqual(updateFilteredDevices(saved, visible, ["router"]), ["offline", "router"]);
  assert.throws(() => updateFilteredDevices(saved, visible, ["unknown"]), /outside this list/);
});

test("edits device labels independently and keeps labels for offline devices", () => {
  const saved = {
    offline: { alias: "Office phone", connectionType: "wifi" } as const,
    printer: { alias: "Old alias", connectionType: "wired" } as const,
  };
  const visible = ["printer", "router"];
  assert.deepEqual(updateDeviceDetails(saved, visible, [
    { id: "printer", alias: "", connectionType: "unknown" },
    { id: "router", alias: " Main router ", connectionType: "wired" },
  ]), {
    offline: saved.offline,
    router: { alias: "Main router", connectionType: "wired" },
  });
  assert.throws(() => updateDeviceDetails(saved, visible, [
    { id: "offline", alias: "Invalid edit", connectionType: "unknown" },
  ]), /outside this scan/);
});
