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

// A place and a straight-line distance in miles around it.
export interface Area {
  place: LatLng;
  miles: number;
}

// The straight-line distance in miles from a geography column to a point.
export function milesBetween(column: unknown, point: LatLng): SQL<number> {
  return sql<number>`(ST_Distance(${column}, ${pointSql(point)}) / ${METRES_PER_MILE})`;
}

// Whether a geography column lies within the area.
export function inArea(column: unknown, { place, miles }: Area): SQL {
  return sql`ST_DWithin(${column}, ${pointSql(place)}, ${miles * METRES_PER_MILE}::double precision)`;
}

export function pointSql({ lat, lng }: LatLng) {
  return sql`ST_SetSRID(ST_MakePoint(${lng}::double precision, ${lat}::double precision), 4326)::geography`;
}

// Postgres returns geography as hex EWKB: byte order, type (with an SRID flag), optional SRID, then x and y.
export function parseEwkbPoint(hex: string): LatLng {
  const bytes = Buffer.from(hex, "hex");
  const littleEndian = bytes.readUInt8(0) === 1;
  const type = littleEndian ? bytes.readUInt32LE(1) : bytes.readUInt32BE(1);
  if ((type & 0xff) !== 1) throw new Error(`expected a point, got geometry type ${type & 0xff}`);
  const offset = type & 0x20000000 ? 9 : 5;
  const read = (at: number) => (littleEndian ? bytes.readDoubleLE(at) : bytes.readDoubleBE(at));
  return { lng: read(offset), lat: read(offset + 8) };
}
