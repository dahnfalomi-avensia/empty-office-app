import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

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
const { OfficeScanner } = await import("./worker.mjs").finally(() => hooks.deregister());

test("a reachable-network scan reports its coverage and preserves the whole-office reading", async () => {
  const values = new Map();
  const scanner = new OfficeScanner({
    storage: {
      kv: { get: (key) => structuredClone(values.get(key)), put: (key, value) => values.set(key, structuredClone(value)) },
      transactionSync: (callback) => callback(),
    },
  });
  async function request(path, method = "GET", payload, address = "203.0.113.1") {
    return scanner.fetch(new Request("https://office.example" + path, {
      method,
      headers: { "CF-Connecting-IP": address },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    }));
  }

  const endpoint = "/api/office/scan";
  const poll = "/api/scanner/poll";
  const main = { adapter: "Wi-Fi", subnet: "192.168.254.0/24", reference: "192.168.254.254" };
  const second = { adapter: "Ethernet 3", subnet: "192.168.0.0/24", reference: "192.168.0.1" };
  const saved = await request("/api/admin/settings", "PUT", { revision: null, coverage: [main, second] });
  assert.equal(saved.status, 200);
  const revision = (await saved.json()).revision;
  const whole = { ready: true, available: true, revision };
  const reachable = { ...whole, ready: false, partialReady: true };
  const scannedAt = new Date().toISOString();
  const fullDevices = ["a".repeat(64), "b".repeat(64)];

  await request(poll, "POST", whole);
  const wholeJob = (await (await request(endpoint, "POST")).json()).jobId;
  assert.equal((await (await request(poll, "POST", whole)).json()).jobId, wholeJob);
  await request(poll, "POST", {
    ...whole, completed: { id: wholeJob, revision, ok: true, scannedAt, deviceIds: fullDevices },
  });

  await request(poll, "POST", reachable);
  assert.equal((await request(endpoint, "POST")).status, 403);
  assert.equal((await request(endpoint + "?mode=partial", "POST", undefined, "203.0.113.2")).status, 403);
  const start = await request(endpoint + "?mode=partial", "POST");
  assert.equal(start.status, 202);
  const { jobId } = await start.json();
  const claim = await (await request(poll, "POST", reachable)).json();
  assert.equal(claim.jobId, jobId);
  assert.equal(claim.jobMode, "partial");
  await request(poll, "POST", {
    ...reachable,
    completed: {
      id: jobId, revision, ok: true, scannedAt, deviceIds: ["c".repeat(64)], scannedScopes: [main],
    },
  });

  const result = await (await request(endpoint + "?job=" + jobId)).json();
  assert.equal(result.result, "complete");
  assert.deepEqual(result.reading, { extraDeviceCount: 2, scannedAt });
  assert.deepEqual(result.partialReading, { extraDeviceCount: 1, scannedAt, subnets: [main.subnet] });
  const otherNetwork = await (await request(endpoint + "?job=" + jobId, "GET", undefined, "203.0.113.2")).json();
  assert.equal(otherNetwork.partialReading, undefined);
  const admin = await (await request("/api/admin/settings")).json();
  assert.deepEqual(admin.devices.map(({ id }) => id).sort(), fullDevices);

  const invalidJob = (await (await request(endpoint + "?mode=partial", "POST")).json()).jobId;
  await request(poll, "POST", reachable);
  await request(poll, "POST", {
    ...reachable,
    completed: {
      id: invalidJob, revision, ok: true, scannedAt, deviceIds: [], scannedScopes: [main, second],
    },
  });
  const rejected = await (await request(endpoint + "?job=" + invalidJob)).json();
  assert.equal(rejected.result, "failed");
  assert.equal(rejected.partialReading, undefined);
  assert.deepEqual(rejected.reading, result.reading);

  const pending = await request(endpoint + "?mode=partial", "POST");
  assert.equal(pending.status, 202);
  const pendingJob = (await pending.json()).jobId;
  await request(poll, "POST", whole);
  assert.equal((await (await request(endpoint + "?job=" + pendingJob)).json()).result, "failed");
  const restored = await (await request(endpoint)).json();
  assert.equal(restored.canScan, true);
  assert.equal(restored.canScanPartial, false);
  assert.equal((await request(endpoint, "POST")).status, 202);
});
