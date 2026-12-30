// Offline city centroids — approximate [lat, lon] for major cities, so a hosted
// listing can be placed on the map and radius-searched WITHOUT any geocoding API
// (fully deterministic, no network). A host can always drop a precise pin
// (lat/lng on the listing) which overrides the centroid. Diaspora-focused: the
// UK/Europe gateways plus the African, Caribbean, Middle East and South Asian
// destinations 3JN serves. Add more freely — it is just a lookup.
const CITY_COORDS = {
  london: [51.5074, -0.1278], manchester: [53.4808, -2.2426], birmingham: [52.4862, -1.8904],
  glasgow: [55.8642, -4.2518], edinburgh: [55.9533, -3.1883], leeds: [53.8008, -1.5491],
  liverpool: [53.4084, -2.9916], bristol: [51.4545, -2.5879], dublin: [53.3498, -6.2603],
  paris: [48.8566, 2.3522], amsterdam: [52.3676, 4.9041], brussels: [50.8503, 4.3517],
  madrid: [40.4168, -3.7038], barcelona: [41.3851, 2.1734], lisbon: [38.7223, -9.1393],
  rome: [41.9028, 12.4964], milan: [45.4642, 9.19], berlin: [52.52, 13.405],
  istanbul: [41.0082, 28.9784], athens: [37.9838, 23.7275],
  dubai: [25.2048, 55.2708], 'abu dhabi': [24.4539, 54.3773], doha: [25.2854, 51.531],
  cairo: [30.0444, 31.2357], casablanca: [33.5731, -7.5898], marrakech: [31.6295, -7.9811],
  lagos: [6.5244, 3.3792], abuja: [9.0765, 7.3986], accra: [5.6037, -0.187],
  nairobi: [-1.2864, 36.8172], 'addis ababa': [9.03, 38.74], 'dar es salaam': [-6.7924, 39.2083],
  kampala: [0.3476, 32.5825], kigali: [-1.9441, 30.0619], 'johannesburg': [-26.2041, 28.0473],
  'cape town': [-33.9249, 18.4241], harare: [-17.8252, 31.0335], lusaka: [-15.3875, 28.3228],
  dakar: [14.7167, -17.4677], abidjan: [5.3599, -4.0083], douala: [4.0511, 9.7679],
  'new york': [40.7128, -74.006], toronto: [43.6532, -79.3832], atlanta: [33.749, -84.388],
  mumbai: [19.076, 72.8777], delhi: [28.6139, 77.209], karachi: [24.8607, 67.0011],
  lahore: [31.5204, 74.3587], dhaka: [23.8103, 90.4125], colombo: [6.9271, 79.8612],
  kingston: [17.9712, -76.7928], 'port of spain': [10.6596, -61.5086], bridgetown: [13.1132, -59.5988],
  bangkok: [13.7563, 100.5018], 'kuala lumpur': [3.139, 101.6869], singapore: [1.3521, 103.8198],
};

// Fuzzy centroid lookup: exact, then substring either way, so "Dubai Marina" →
// dubai and "greater london" → london. Returns [lat, lon] or null.
export function cityCentroid(name) {
  const n = String(name || '').trim().toLowerCase();
  if (!n) return null;
  if (CITY_COORDS[n]) return CITY_COORDS[n];
  for (const [city, xy] of Object.entries(CITY_COORDS)) {
    if (n.includes(city) || city.includes(n)) return xy;
  }
  return null;
}

export function knownCities() { return Object.keys(CITY_COORDS); }
