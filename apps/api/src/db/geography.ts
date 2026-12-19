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

const METRES_PER_MILE = 1609.344;

export interface Area {
  place: LatLng;
  miles: number;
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
