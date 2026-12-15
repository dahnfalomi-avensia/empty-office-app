const radians = Math.PI / 180;
const earthRadiusKm = 6371;
const officeRadiusKm = 12;
const maximumAccuracyMeters = 3_000;
// City centers derived from GeoNames (CC BY 4.0). See the README.
const offices = [
  ["Cebu", 10.31672, 123.89071],
  ["Lund", 55.70584, 13.19321],
  ["Malmo", 55.60587, 13.00073],
  ["Helsingborg", 56.04673, 12.69437],
  ["Gothenburg", 57.70716, 11.96679],
  ["Stockholm", 59.32938, 18.06871],
];

export function officeTitle({ latitude, longitude, accuracy }) {
  if (![latitude, longitude, accuracy].every(Number.isFinite) ||
      Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 || accuracy > maximumAccuracyMeters) {
    return null;
  }

  let nearest = null;
  const latitudeCosine = Math.cos(latitude * radians);
  // The accuracy radius must fit inside the office area.
  let closest = Math.sin((officeRadiusKm - accuracy / 1000) / (2 * earthRadiusKm)) ** 2;
  for (const [name, cityLatitude, cityLongitude] of offices) {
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
  return nearest ? `${nearest} Office` : null;
}
