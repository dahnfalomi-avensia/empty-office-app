import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { runHostedScanner } from "../lib/hosted-connector.mjs";

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "cloudflare:workers") {
      return {
        url: "data:text/javascript,export class DurableObject { constructor(ctx) { this.ctx = ctx; } }",
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

test("the scanner becomes available again after a claimed job loses coverage", async (t) => {
  const settings = { revision: 1, key: "test-key", coverage: [
    { adapter: "Missing test adapter", subnet: "192.0.2.0/24", reference: "192.0.2.1" },
  ] };
  const controller = new AbortController();
  const polls = [];
  t.mock.method(globalThis, "fetch", async (_url, { body }) => {
    polls.push(JSON.parse(body));
    // A job can arrive after the scanner's network has changed.
    const jobId = polls.length === 2 ? "job" : undefined;
    if (polls.length === 3) controller.abort();
    return Response.json({ settings, jobId });
  });

  await runHostedScanner({ url: "https://office.example", token: "test" }, {
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
    status() {},
  });
  assert.equal(polls.length, 3);
  assert.equal(polls[2].available, true);
  assert.equal(polls[2].ready, false);
  assert.deepEqual(polls[2].completed, { id: "job", revision: 1, ok: false });
});
const { OfficeScanner, default: worker } = await import("./worker.mjs").finally(() => hooks.deregister());

function testOffice() {
  const values = new Map();
  const scanner = new OfficeScanner({
    storage: {
      kv: { get: (key) => structuredClone(values.get(key)), put: (key, value) => values.set(key, structuredClone(value)) },
      transactionSync: (callback) => callback(),
    },
  });
  return function request(path, method = "GET", payload, address = "203.0.113.1") {
    return scanner.fetch(new Request("https://office.example" + path, {
      method,
      headers: { "CF-Connecting-IP": address },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }));
  };
}

test("a whole-office scan keeps device records in admin and shares counts on the office connection", async () => {
  const request = testOffice();
  const endpoint = "/api/office/scan";
  const poll = "/api/scanner/poll";
  const main = { adapter: "Wi-Fi", subnet: "192.168.254.0/24", reference: "192.168.254.254" };
  const second = { adapter: "Ethernet 3", subnet: "192.168.0.0/24", reference: "192.168.0.1" };
  const saved = await request("/api/admin/settings", "PUT", { revision: null, coverage: [main, second] });
  assert.equal(saved.status, 200);
  const revision = (await saved.json()).revision;
  const whole = { ready: true, available: true, revision };
  const scannedAt = new Date().toISOString();
  const [mainDevice, secondDevice, bothDevice] = ["a".repeat(64), "b".repeat(64), "c".repeat(64)];

  await request(poll, "POST", { ...whole, ready: false });
  assert.equal((await request(endpoint, "POST")).status, 403);
  await request(poll, "POST", whole);
  const wholeJob = (await (await request(endpoint, "POST")).json()).jobId;
  assert.equal((await (await request(poll, "POST", whole)).json()).jobId, wholeJob);
  await request(poll, "POST", {
    ...whole,
    completed: {
      id: wholeJob, revision, ok: true, scannedAt,
      deviceIds: [mainDevice, secondDevice, bothDevice, bothDevice],
      deviceSubnets: {
        [mainDevice]: [main.subnet, "10.0.0.0/24"],
        [secondDevice]: [second.subnet],
        [bothDevice]: [main.subnet, second.subnet, main.subnet],
      },
    },
  });

  const result = await (await request(endpoint + "?job=" + wholeJob)).json();
  assert.equal(result.result, "complete");
  assert.deepEqual(result.reading, { extraDeviceCount: 3, scannedAt });
  assert.deepEqual(result.networks.map(({ subnet, count }) => [subnet, count]), [[main.subnet, 2], [second.subnet, 2]]);
  assert.equal(JSON.stringify(result).includes(mainDevice), false);
  const outside = await (await request(endpoint, "GET", undefined, "203.0.113.2")).json();
  assert.equal(outside.networks, undefined);
  await request(poll, "POST", {
    ...whole, ready: false, networks: [{ subnet: main.subnet, adapter: main.adapter, name: "Office Wi-Fi" }],
  });
  const switching = await (await request(endpoint)).json();
  assert.equal(switching.canScan, false);
  assert.deepEqual(switching.networks.map(({ connectedName }) => connectedName), ["Office Wi-Fi", null]);
  assert.deepEqual(switching.reading, result.reading);
  const firstOverview = await (await request("/api/admin/networks")).json();
  assert.deepEqual(firstOverview.networks.map(({ connected, windowsName }) => [connected, windowsName]),
    [[true, "Office Wi-Fi"], [false, null]]);
  await request(poll, "POST", { ...whole, ready: false, networks: [] });
  const disconnected = await (await request("/api/admin/networks")).json();
  assert.deepEqual(disconnected.networks.map(({ connected, windowsName, currentWindowsName }) =>
    [connected, windowsName, currentWindowsName]), [[false, "Office Wi-Fi", false], [false, null, false]]);
  const admin = await (await request("/api/admin/settings")).json();
  const labelled = await request("/api/admin/settings", "PUT", {
    revision: admin.revision,
    coverage: admin.coverage,
    networkLabels: { [main.subnet]: "  Main network  ", [second.subnet]: "Guest" },
  });
  assert.equal(labelled.status, 200);
  assert.deepEqual((await labelled.json()).networkLabels, { [main.subnet]: "Main network", [second.subnet]: "Guest" });
  const afterLabels = await (await request(endpoint)).json();
  assert.deepEqual(afterLabels.reading, result.reading);
  assert.deepEqual(afterLabels.networks.map(({ label }) => label), ["Main network", "Guest"]);
  assert.deepEqual(Object.fromEntries(admin.devices.map(({ id, subnets }) => [id, subnets])), {
    [mainDevice]: [main.subnet],
    [secondDevice]: [second.subnet],
    [bothDevice]: [main.subnet, second.subnet],
  });
});

test("switching Wi-Fi preserves earlier subnet results and updates the deduplicated office count", async () => {
  const request = testOffice();
  const endpoint = "/api/office/scan";
  const poll = "/api/scanner/poll";
  const a = "192.168.0.0/24";
  const b = "192.168.254.0/24";
  const coverage = [
    { adapter: "Wi-Fi", subnet: a, reference: "192.168.0.1" },
    { adapter: "Wi-Fi", subnet: b, reference: "192.168.254.254" },
  ];
  const settings = await (await request("/api/admin/settings", "PUT", { revision: null, coverage })).json();
  const revision = settings.revision;
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  const shared = "c".repeat(64);
  const pollOn = (subnet, completed) => request(poll, "POST", {
    ready: true, available: true, revision, partialCoverage: true,
    networks: [{ adapter: "Wi-Fi", subnet }], completed,
  });
  const start = async () => {
    const res = await request(endpoint, "POST");
    assert.equal(res.status, 202);
    return (await res.json()).jobId;
  };
  async function scan(subnet, ids, scannedAt) {
    await pollOn(subnet);
    const jobId = await start();
    const job = await (await pollOn(subnet)).json();
    assert.deepEqual(job.scanSubnets, [subnet]);
    assert.equal(job.jobId, jobId);
    const completed = { id: jobId, revision, ok: true, scannedAt, scannedSubnets: [subnet],
      deviceIds: ids, deviceSubnets: Object.fromEntries(ids.map((id) => [id, [subnet]])) };
    await pollOn(subnet, completed);
    const result = await (await request(`${endpoint}?job=${jobId}`)).json();
    assert.equal(result.result, "complete");
    return result;
  }
  const when = new Date(Date.now() - 3000).toISOString();
  const later = new Date(Date.now() - 2000).toISOString();
  const firstResult = await scan(a, [first, shared], when);
  assert.equal(firstResult.unscannedNetworkCount, 1);
  assert.equal(firstResult.reading.extraDeviceCount, 2);
  const both = await scan(b, [second, shared], later);
  assert.equal(both.unscannedNetworkCount, 0);
  assert.equal(both.reading.extraDeviceCount, 3);
  assert.deepEqual(both.networks.map(({ count, scannedAt }) => [count, scannedAt]), [[2, when], [2, later]]);
  const admin = await (await request("/api/admin/settings")).json();
  assert.deepEqual(admin.devices.find(({ id }) => id === shared).subnets, [a, b]);
  assert.equal(JSON.stringify(both).includes(shared), false);

  await pollOn(a);
  const interrupted = await start();
  assert.equal((await (await pollOn(b)).json()).jobId, null);
  const rejected = await (await request(`${endpoint}?job=${interrupted}`)).json();
  assert.equal(rejected.result, "failed");
  assert.deepEqual(rejected.reading, both.reading);

  const empty = await scan(a, [], new Date().toISOString());
  assert.equal(empty.reading.extraDeviceCount, 2);
  assert.deepEqual(empty.networks.map(({ count }) => count), [0, 2]);
  assert.equal((await (await request("/api/admin/settings")).json()).devices.find(({ id }) => id === first).status, "offline");
});

test("network status stays behind administrator sign-in", async () => {
  const response = await worker.fetch(new Request("https://office.example/api/admin/networks"), {});
  assert.equal(response.status, 403);
});

test("admin discovery shows unsaved networks without making them eligible to scan", async () => {
  const request = testOffice();
  const unsaved = { adapter: "Wi-Fi", name: "Guest Wi-Fi", subnet: "192.168.254.0/24" };
  const unsupported = { adapter: "Ethernet", name: "Wide network", subnet: "10.1.0.0/16" };
  await request("/api/scanner/poll", "POST", {
    ready: false, available: true, revision: null,
    detectedNetworks: [unsaved, unsupported, unsaved, { ...unsaved, subnet: "192.168.254.121/24" }],
  });
  const admin = await (await request("/api/admin/networks")).json();
  assert.equal(admin.scannerOnline, true);
  assert.deepEqual(admin.networks, []);
  assert.deepEqual(admin.detectedNetworks, [
    { ...unsaved, canAdd: true },
    { ...unsupported, canAdd: false },
  ]);
  const status = await (await request("/api/office/scan")).json();
  assert.equal(status.canScan, false);
  assert.equal(JSON.stringify(status).includes(unsaved.name), false);
  assert.equal(JSON.stringify(status).includes(unsaved.subnet), false);
  assert.equal((await request("/api/office/scan", "POST")).status, 403);
  const saved = await request("/api/admin/settings", "PUT", {
    revision: null,
    coverage: [{ adapter: unsaved.adapter, subnet: unsaved.subnet, reference: "192.168.254.254" }],
  });
  assert.equal(saved.status, 200);
  assert.deepEqual((await (await request("/api/admin/networks")).json()).detectedNetworks,
    [{ ...unsupported, canAdd: false }]);
});

test("the previous scanner is assigned only its connected subnet and gets the full saved list back", async () => {
  const request = testOffice();
  const coverage = [
    { adapter: "Wi-Fi", subnet: "192.168.0.0/24", reference: "192.168.0.1" },
    { adapter: "Wi-Fi", subnet: "192.168.254.0/24", reference: "192.168.254.254" },
  ];
  const { revision } = await (await request("/api/admin/settings", "PUT", { revision: null, coverage })).json();
  const pollPath = "/api/scanner/poll";
  const scanPath = "/api/office/scan";
  const connected = coverage[1];
  const payload = { ready: false, available: true, revision, canIncludeScanner: true, networks: [connected] };
  assert.deepEqual((await (await request(pollPath, "POST", payload)).json()).settings.coverage, coverage);
  const pending = await request(scanPath, "POST");
  assert.equal(pending.status, 202);
  const { jobId } = await pending.json();
  const claim = await (await request(pollPath, "POST", payload)).json();
  assert.equal(claim.jobId, jobId);
  assert.deepEqual(claim.settings.coverage, [connected]);
  const reported = await (await request(pollPath, "POST", {
    ...payload,
    ready: true,
    completed: { id: jobId, revision, ok: true, scannedAt: new Date().toISOString(), deviceIds: [], deviceSubnets: {} },
  })).json();
  assert.deepEqual(reported.settings.coverage, coverage);
  const result = await (await request(scanPath + "?job=" + jobId)).json();
  assert.equal(result.result, "complete");
  assert.deepEqual(result.networks.map(({ count }) => count), [null, 0]);
});
