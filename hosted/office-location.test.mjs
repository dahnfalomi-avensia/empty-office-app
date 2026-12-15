import assert from "node:assert/strict";
import { test } from "node:test";
import { officeTitle } from "./office-location.mjs";

test("the dashboard uses exactly the six configured names", () => {
  for (const [latitude, longitude, expected] of [
    [10.31028, 123.94944, "Cebu Office"], // Lapu-Lapu City
    [55.70584, 13.19321, "Lund Office"],
    [55.60587, 13.00073, "Malmo Office"],
    [56.04673, 12.69437, "Helsingborg Office"],
    [57.70716, 11.96679, "Gothenburg Office"],
    [59.32938, 18.06871, "Stockholm Office"],
  ]) {
    assert.equal(officeTitle({ latitude, longitude, accuracy: 80 }), expected);
  }
});

test("unlisted places and imprecise fixes leave the default title in place", () => {
  assert.equal(officeTitle({ latitude: 35.6895, longitude: 139.69171, accuracy: 80 }), null);
  assert.equal(officeTitle({ latitude: 55.70584, longitude: 13.19321, accuracy: 5000 }), null);
  assert.equal(officeTitle({ latitude: 55.90, longitude: 13.19321, accuracy: 80 }), null);
});
