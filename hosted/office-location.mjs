const radians = Math.PI / 180;
const earthRadiusKm = 6371;
const maximumDistanceKm = 20;
const maximumAccuracyMeters = 10_000;

export function nearestOfficeCity(cities, { latitude, longitude, accuracy }) {
  if (![latitude, longitude, accuracy].every(Number.isFinite) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 || accuracy > maximumAccuracyMeters) {
    return null;
  }

  let nearest = null;
  const latitudeCosine = Math.cos(latitude * radians);
  // Compare the haversine values directly to avoid computing a distance for each city.
  let closest = Math.sin((maximumDistanceKm - accuracy / 1000) / (2 * earthRadiusKm)) ** 2;
  for (const [name, cityLatitude, cityLongitude] of cities) {
    const latitudeDelta = (cityLatitude - latitude) * radians;
    const latitudeScore = Math.sin(latitudeDelta / 2) ** 2;
    if (latitudeScore >= closest) continue;
    const longitudeDelta = (cityLongitude - longitude) * radians;
    const distanceScore = latitudeScore + latitudeCosine * Math.cos(cityLatitude * radians) *
      Math.sin(longitudeDelta / 2) ** 2;
    if (distanceScore < closest) {
      closest = distanceScore;
      nearest = name;
    }
  }
  return nearest;
}

export async function officeTitle(coords) {
  if (coords.accuracy > maximumAccuracyMeters) return null;
  const response = await fetch("/office-cities.json.gz", { signal: AbortSignal.timeout(10_000) });
  if (!response.ok || !response.body) return null;
  const data = response.body.pipeThrough(new DecompressionStream("gzip"));
  const name = nearestOfficeCity(await new Response(data).json(), coords);
  return name ? `${name} office` : null;
}
