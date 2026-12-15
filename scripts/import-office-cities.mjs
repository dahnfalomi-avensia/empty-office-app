import { readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";

const source = process.argv[2];
if (!source) throw new Error("Pass the path to the extracted GeoNames cities500.txt file.");

const cities = (await readFile(source, "utf8")).trimEnd().split(/\r?\n/).map((line) => {
  const [, name, , , latitude, longitude] = line.split("\t", 6);
  if (!name || !latitude || !longitude || !Number.isFinite(+latitude) || !Number.isFinite(+longitude)) {
    throw new Error("Invalid GeoNames city row.");
  }
  return [name, +Number(latitude).toFixed(4), +Number(longitude).toFixed(4)];
});

await writeFile(new URL("../hosted/office-cities.json.gz", import.meta.url), gzipSync(JSON.stringify(cities)));
console.log(`Imported ${cities.length} cities and towns.`);
