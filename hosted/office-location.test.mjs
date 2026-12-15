import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { nearestOfficeCity, officeTitle } from "./office-location.mjs";

const archive = readFileSync(new URL("./office-cities.json.gz", import.meta.url));
const cities = JSON.parse(gunzipSync(archive));

test("office titles resolve across regions with the bundled city data", () => {
  for (const [latitude, longitude, expected] of [
    [55.70584, 13.19321, "Lund"],
    [10.31028, 123.94944, "Lapu-Lapu City"],
    [35.6895, 139.69171, "Tokyo"],
    [-1.28333, 36.81667, "Nairobi"],
  ]) {
    assert.equal(nearestOfficeCity(cities, { latitude, longitude, accuracy: 80 }), expected);
  }
});

test("the dashboard keeps its default if a fix is too coarse or far from a town", () => {
  assert.equal(nearestOfficeCity(cities, { latitude: 55.70584, longitude: 13.19321, accuracy: 20_000 }), null);
  assert.equal(nearestOfficeCity(cities, { latitude: 0, longitude: 0, accuracy: 20 }), null);
});

test("the title lookup downloads a fixed asset without sending coordinates", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(archive));
  const title = await officeTitle({ latitude: 55.70584, longitude: 13.19321, accuracy: 80 });
  assert.equal(title, "Lund office");
  assert.equal(fetch.mock.calls[0].arguments[0], "/office-cities.json.gz");
  assert.deepEqual(Object.keys(fetch.mock.calls[0].arguments[1]), ["signal"]);
});
