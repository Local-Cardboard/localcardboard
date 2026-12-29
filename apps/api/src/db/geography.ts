import { sql, type SQL } from "drizzle-orm";
import { customType } from "drizzle-orm/pg-core";

export interface LatLng {
  lat: number;
  lng: number;
}

// PostGIS geography point in WGS 84, so distances come out in metres on the real earth.
export const geographyPoint = customType<{ data: LatLng; driverData: string }>({
  dataType: () => "geography(Point, 4326)",
  toDriver: (value) => pointSql(value),
  fromDriver: (value) => parseEwkbPoint(value),
});

export const METRES_PER_MILE = 1609.344;

const WGS84_A = 6_378_137.0;
const WGS84_F = 1 / 298.257_223_563;
const WGS84_B = WGS84_A * (1 - WGS84_F);
const WGS84_MEAN_RADIUS = 6_371_008.7714;
const DEG_TO_RAD = Math.PI / 180;

// Geodesic distance in metres on the WGS 84 ellipsoid (Vincenty's inverse formula, with a
// spherical fallback only for nearly-antipodal pairs where Vincenty does not converge).
// Matches PostGIS ST_Distance on geography(Point, 4326) to sub-millimetre accuracy.
export function geodesicMetres(a: LatLng, b: LatLng): number {
  if (a.lat === b.lat && a.lng === b.lng) return 0;
  const lat1 = a.lat * DEG_TO_RAD;
  const lat2 = b.lat * DEG_TO_RAD;
  let L = (b.lng - a.lng) * DEG_TO_RAD;
  if (L > Math.PI) L -= 2 * Math.PI;
  else if (L < -Math.PI) L += 2 * Math.PI;

  const U1 = Math.atan((1 - WGS84_F) * Math.tan(lat1));
  const U2 = Math.atan((1 - WGS84_F) * Math.tan(lat2));
  const sinU1 = Math.sin(U1);
  const cosU1 = Math.cos(U1);
  const sinU2 = Math.sin(U2);
  const cosU2 = Math.cos(U2);

  let lambda = L;
  let sinSigma = 0;
  let cosSigma = 0;
  let sigma = 0;
  let cosSqAlpha = 0;
  let cos2SigmaM = 0;
  let converged = false;

  for (let i = 0; i < 200; i++) {
    const sinLambda = Math.sin(lambda);
    const cosLambda = Math.cos(lambda);
    sinSigma = Math.hypot(cosU2 * sinLambda, cosU1 * sinU2 - sinU1 * cosU2 * cosLambda);
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosLambda;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinLambda) / sinSigma;
    cosSqAlpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cosSqAlpha === 0 ? 0 : cosSigma - (2 * sinU1 * sinU2) / cosSqAlpha;
    const C = (WGS84_F / 16) * cosSqAlpha * (4 + WGS84_F * (4 - 3 * cosSqAlpha));
    const prev = lambda;
    lambda =
      L +
      (1 - C) *
        WGS84_F *
        sinAlpha *
        (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - prev) <= 1e-12) {
      converged = true;
      break;
    }
  }

  if (!converged) {
    const dLat = lat2 - lat1;
    const dLng = L;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * WGS84_MEAN_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  const uSq = (cosSqAlpha * (WGS84_A * WGS84_A - WGS84_B * WGS84_B)) / (WGS84_B * WGS84_B);
  const A = 1 + (uSq / 16384) * (4096 + uSq * (-768 + uSq * (320 - 175 * uSq)));
  const B = (uSq / 1024) * (256 + uSq * (-128 + uSq * (74 - 47 * uSq)));
  const deltaSigma =
    B *
    sinSigma *
    (cos2SigmaM +
      (B / 4) *
        (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM) -
          (B / 6) *
            cos2SigmaM *
            (-3 + 4 * sinSigma * sinSigma) *
            (-3 + 4 * cos2SigmaM * cos2SigmaM)));
  return WGS84_B * A * (sigma - deltaSigma);
}

export function milesFromMetres(distanceMetres: number): number {
  return Math.round(distanceMetres * 1e8) / 1e8 / METRES_PER_MILE;
}

export interface Area {
  place: LatLng;
  miles: number;
}

export function assertArea({ place, miles }: Area): void {
  if (!isOnEarth(place)) {
    throw new RangeError(`a search area around ${place.lat},${place.lng} isn't on the earth`);
  }
  if (!isDistance(miles)) throw new RangeError(`a search area of ${miles} miles isn't an area`);
}

export type InvalidArea = { invalid: "place" | "miles"; value: string | undefined };

export function parseArea(
  place: string | undefined,
  miles: string | undefined,
): { area?: Area } | InvalidArea {
  if (place === undefined && miles === undefined) return {};
  const parts = (place ?? "").split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  const [lat = NaN, lng = NaN] = parts;
  if (parts.length !== 2 || !isOnEarth({ lat, lng })) return { invalid: "place", value: place };
  const distance = Number(miles);
  if (!isDistance(distance)) return { invalid: "miles", value: miles };
  return { area: { place: { lat, lng }, miles: distance } };
}

export function milesBetween(column: unknown, point: LatLng): SQL<number> {
  return sql<number>`(ST_Distance(${column}, ${pointSql(point)}) / ${METRES_PER_MILE})`;
}

export function inArea(column: unknown, { place, miles }: Area): SQL {
  return sql`ST_DWithin(${column}, ${pointSql(place)}, ${metres(miles)}::double precision)`;
}

// A latitude from -90 to 90 and a longitude from -180 to 180. PostGIS moves a place off
// the earth into range with only a notice, and finds nothing near a NaN one.
export function isOnEarth({ lat, lng }: LatLng): boolean {
  return (
    Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180
  );
}

// Above 0, and few enough miles that its metres are a number: PostGIS reads an
// overflow to Infinity as everywhere.
export function isDistance(miles: number): boolean {
  return Number.isFinite(miles) && miles > 0 && Number.isFinite(metres(miles));
}

function metres(miles: number): number {
  return miles * METRES_PER_MILE;
}

function pointSql({ lat, lng }: LatLng) {
  return sql`ST_SetSRID(ST_MakePoint(${lng}::double precision, ${lat}::double precision), 4326)::geography`;
}

// Postgres returns geography as hex EWKB: byte order, type (with an SRID flag), optional SRID, then x and y.
function parseEwkbPoint(hex: string): LatLng {
  const bytes = Buffer.from(hex, "hex");
  const littleEndian = bytes.readUInt8(0) === 1;
  const type = littleEndian ? bytes.readUInt32LE(1) : bytes.readUInt32BE(1);
  if ((type & 0xff) !== 1) throw new Error(`expected a point, got geometry type ${type & 0xff}`);
  const offset = type & 0x20000000 ? 9 : 5;
  const read = (at: number) => (littleEndian ? bytes.readDoubleLE(at) : bytes.readDoubleBE(at));
  return { lng: read(offset), lat: read(offset + 8) };
}
