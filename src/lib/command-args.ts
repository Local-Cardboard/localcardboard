import { isDistance, isOnEarth, type Area } from "@/db/geography";

// A command's arguments, for parseArgs, with each search that starts with a minus
// (`-is:digital`, `-t:goblin`) given a leading space, so parseArgs reads it as a
// search and not as an unknown option. Long options (`--names`) are left alone.
// Trim each positional after parsing.
export function commandArgs(args: string[] = process.argv.slice(2)): string[] {
  return args.map((arg) => (/^-[^-]/.test(arg) ? ` ${arg}` : arg));
}

// A search area from --place (latitude,longitude) and --miles, which go together
// (decision 73); none without either. An area search would refuse is refused here,
// before the command connects (isOnEarth, isDistance), and so is an empty part, which
// Number reads as 0.
export function readArea(place: string | undefined, miles: string | undefined): Area | undefined {
  if (place === undefined && miles === undefined) return undefined;
  if (place === undefined) throw new Error("--miles needs --place");
  const parts = place.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)));
  const [lat = NaN, lng = NaN] = parts;
  if (parts.length !== 2 || !isOnEarth({ lat, lng })) {
    throw new Error(
      `--place takes a latitude from -90 to 90 and a longitude from -180 to 180, such as 36.154,-95.9928, not ${place}`,
    );
  }
  if (miles === undefined) throw new Error("--place needs --miles");
  const distance = Number(miles);
  if (!isDistance(distance)) {
    throw new Error(`--miles takes a distance above 0, not ${miles}`);
  }
  return { place: { lat, lng }, miles: distance };
}
