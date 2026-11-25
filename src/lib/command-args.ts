import type { Area } from "@/db/geography";

// A command's arguments, for parseArgs, with each search that starts with a minus
// (`-is:digital`, `-t:goblin`) given a leading space, so parseArgs reads it as a
// search and not as an unknown option. Long options (`--names`) are left alone.
// Trim each positional after parsing.
export function commandArgs(args: string[] = process.argv.slice(2)): string[] {
  return args.map((arg) => (/^-[^-]/.test(arg) ? ` ${arg}` : arg));
}

// A search area from --place (latitude,longitude) and --miles, which go together
// (decision 74); none without either.
export function readArea(place: string | undefined, miles: string | undefined): Area | undefined {
  if (place === undefined && miles === undefined) return undefined;
  const [lat, lng, ...rest] = (place ?? "").split(",").map(Number);
  if (lat === undefined || lng === undefined || rest.length > 0 || [lat, lng].some(Number.isNaN)) {
    throw new Error("--place takes latitude,longitude, such as 36.154,-95.9928");
  }
  if (miles === undefined) throw new Error("--place needs --miles");
  return { place: { lat, lng }, miles: Number(miles) };
}
