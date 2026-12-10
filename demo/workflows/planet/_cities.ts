/** The cities the weather workflows watch, by region — one Open-Meteo call per region. */
export const REGIONS = {
  Americas: [
    ["New York", 40.71, -74.01], ["Los Angeles", 34.05, -118.24], ["Mexico City", 19.43, -99.13],
    ["São Paulo", -23.55, -46.63], ["Buenos Aires", -34.6, -58.38], ["Toronto", 43.65, -79.38],
    ["Anchorage", 61.22, -149.9], ["Lima", -12.05, -77.04],
  ],
  Europe: [
    ["London", 51.51, -0.13], ["Paris", 48.86, 2.35], ["Berlin", 52.52, 13.4], ["Madrid", 40.42, -3.7],
    ["Moscow", 55.76, 37.62], ["Reykjavík", 64.15, -21.94], ["Istanbul", 41.01, 28.98],
  ],
  "Africa & Middle East": [
    ["Cairo", 30.04, 31.24], ["Lagos", 6.52, 3.38], ["Nairobi", -1.29, 36.82], ["Cape Town", -33.92, 18.42],
    ["Dubai", 25.2, 55.27], ["Riyadh", 24.71, 46.68],
  ],
  Asia: [
    ["Tokyo", 35.68, 139.69], ["Seoul", 37.57, 126.98], ["Beijing", 39.9, 116.41], ["Delhi", 28.61, 77.21],
    ["Mumbai", 19.08, 72.88], ["Bangkok", 13.76, 100.5], ["Singapore", 1.35, 103.82], ["Kuala Lumpur", 3.14, 101.69],
    ["Jakarta", -6.21, 106.85], ["Manila", 14.6, 120.98],
  ],
  Oceania: [
    ["Sydney", -33.87, 151.21], ["Auckland", -36.85, 174.76], ["Perth", -31.95, 115.86], ["Honolulu", 21.31, -157.86],
  ],
} as const satisfies Record<string, readonly (readonly [string, number, number])[]>;

export type Region = keyof typeof REGIONS;
export const REGION_NAMES = Object.keys(REGIONS) as Region[];

/** WMO weather codes, as words. */
export function sky(code: number): string {
  if (code === 0) return "clear";
  if (code <= 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code <= 48) return "fog";
  if (code <= 57) return "drizzle";
  if (code <= 67) return "rain";
  if (code <= 77) return "snow";
  if (code <= 82) return "showers";
  if (code <= 86) return "snow showers";
  return "thunderstorm";
}
