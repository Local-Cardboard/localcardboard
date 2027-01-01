// Builds the data that Photon looks places up in. It needs Java 21 or later and unzip.
//   npm run places:index
// It keeps downloads and builds in ~/.local/share/localcardboard/photon, or in --out. A new
// build becomes `current` only after its test lookups pass. The one before stays as `previous`.
// Restart Photon to load it.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  createReadStream,
  existsSync,
  linkSync,
  mkdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { mapConcurrent } from "@/lib/concurrency";
import { createHttpClient } from "@/lib/http-client";
import { findPlaces, photonReady } from "@/lib/photon";
import { placeLines } from "./place-file";

const GEONAMES = "https://download.geonames.org/export/";
const CENSUS = "https://www2.census.gov/geo/docs/";
// Before changing a year or version here, review the new file's columns and its terms in
// data/source-terms.json. GeoNames replaces its files daily and publishes no hashes.
const FILES: Record<string, { url: string; sha256?: string }> = {
  "photon.jar": {
    url: "https://github.com/komoot/photon/releases/download/1.3.0/photon-1.3.0.jar",
    sha256: "a89707c0045e4807b2a1180e132e68e108d998709f48b6c94b98a6e281f571a5",
  },
  "us.zip": { url: GEONAMES + "dump/US.zip" },
  "pr.zip": { url: GEONAMES + "dump/PR.zip" },
  "states.txt": { url: GEONAMES + "dump/admin1CodesASCII.txt" },
  "counties.txt": { url: GEONAMES + "dump/admin2Codes.txt" },
  "us-zips.zip": { url: GEONAMES + "zip/US.zip" },
  "pr-zips.zip": { url: GEONAMES + "zip/PR.zip" },
  "census-places.zip": {
    url: CENSUS + "maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_place_national.zip",
    sha256: "cf262fc92b2326f7a8c62a89d156a60eb17d64d6d35f7a62310c43bb08972c06",
  },
  "census-zips.zip": {
    url: CENSUS + "maps-data/data/gazetteer/2024_Gazetteer/2024_Gaz_zcta_national.zip",
    sha256: "7b85c04a131672f58b38a950eb82855d5fd4054f0bd9bc3f69aa28897a714e3d",
  },
  "census-counties.txt": {
    url: CENSUS + "reference/codes2020/national_place_by_county2020.txt",
    sha256: "9996494d33cf6ee4527491508aa1b8dae85dcff3a979886e19b0b375e5d06ec6",
  },
};
const PORT = 2323;

const { values } = parseArgs({
  options: {
    out: { type: "string", default: join(homedir(), ".local/share/localcardboard/photon") },
  },
});
const out = resolve(values.out);
const downloads = join(out, "downloads");
mkdirSync(downloads, { recursive: true, mode: 0o700 });

// A saved download is used again, so a stopped run can continue. Delete the folder to refresh.
const DOWNLOAD_CONCURRENCY = 4;
const client = createHttpClient();
const missingDownloads = Object.entries(FILES).filter(
  ([name]) => !existsSync(join(downloads, name)),
);
await mapConcurrent(missingDownloads, DOWNLOAD_CONCURRENCY, async ([name, { url, sha256 }]) => {
  const path = join(downloads, name);
  console.log(`Downloading ${url}`);
  if (sha256) await client.download(url, `${path}.part`, { sha256, maxBytes: 120_000_000 });
  else await writeFile(`${path}.part`, await client.getBytes(url, "*/*"));
  await rename(`${path}.part`, path);
});

async function* rows(file: string, { member = "", separator = "\t", skip = 0 } = {}) {
  const path = join(downloads, file);
  const unzip = member
    ? spawn("unzip", ["-p", path, member], { stdio: ["ignore", "pipe", "inherit"] })
    : undefined;
  const closed = unzip && once(unzip, "close");
  const input: Readable = unzip?.stdout ?? createReadStream(path);
  let left = skip;
  for await (const line of createInterface({ input, crlfDelay: Infinity }))
    if (left-- <= 0 && line) yield line.trimEnd().split(separator);
  const code: unknown = (await closed)?.[0];
  if (code) throw new Error(`unzip stopped with ${String(code)} on ${file}`);
}

async function* both(...parts: AsyncIterable<string[]>[]) {
  for (const part of parts) yield* part;
}

const { lines, towns, zips } = await placeLines({
  points: both(rows("us.zip", { member: "US.txt" }), rows("pr.zip", { member: "PR.txt" })),
  zips: both(rows("us-zips.zip", { member: "US.txt" }), rows("pr-zips.zip", { member: "PR.txt" })),
  states: rows("states.txt"),
  counties: rows("counties.txt"),
  censusPlaces: rows("census-places.zip", { member: "*.txt", skip: 1 }),
  censusZips: rows("census-zips.zip", { member: "*.txt", skip: 1 }),
  censusCounties: rows("census-counties.txt", { separator: "|", skip: 1 }),
});
// The first build held 164,000 towns and 41,000 ZIP codes.
if (towns < 150_000 || zips < 40_000)
  throw new Error(`Only ${towns} towns and ${zips} ZIP codes. A download may be cut short.`);
console.log(`Importing ${towns} towns and ${zips} ZIP codes`);

const name = new Date().toISOString().replaceAll(/[:.]/g, "");
const build = join(out, "builds", name);
mkdirSync(build, { recursive: true, mode: 0o700 });
linkSync(join(downloads, "photon.jar"), join(build, "photon.jar"));
const synonyms = ["saint,st", "sainte,ste", "fort,ft", "mount,mt"];
writeFileSync(join(build, "synonyms.json"), JSON.stringify({ search_synonyms: synonyms }));
writeFileSync(join(build, "places.jsonl"), lines.join("\n") + "\n");
const importJava = ["-Xmx1g", "-jar", "photon.jar"];
const serveJava = ["-Xmx256m", "-jar", "photon.jar"];
const load = ["import", "-import-file", "places.jsonl", "-data-dir", ".", "-languages", "en"];
execFileSync("java", [...importJava, ...load, "-extra-tags", "st"], {
  cwd: build,
  stdio: ["ignore", "ignore", "inherit"],
});
rmSync(join(build, "places.jsonl"));

// What a player types, and the place that must come first.
const LOOKUPS: [string, string][] = [
  ["Tul", "Tulsa, OK"],
  ["broken arow", "Broken Arrow, OK"],
  ["Owasso, OK", "Owasso, OK"],
  ["Cleveland, Oklahoma", "Cleveland, OK"],
  ["Mt Pleasant, SC", "Mount Pleasant, SC"],
  ["St Louis", "St. Louis, MO"],
  ["Nashville", "Nashville, TN"],
  ["okc", "Oklahoma City, OK"],
  ["74104", "74104, Tulsa, OK"],
  ["00601", "00601, Adjuntas, PR"],
];
const args = ["serve", "-data-dir", ".", "-synonym-file", "synonyms.json"];
const listen = ["-listen-ip", "127.0.0.1", "-listen-port", String(PORT)];
const url = `http://127.0.0.1:${PORT}`;
// Another server here would pass the test lookups in place of the new build.
if (await photonReady(url).catch(() => false)) throw new Error(`Stop the Photon on port ${PORT}`);
const photon = spawn("java", [...serveJava, ...args, ...listen], { cwd: build, stdio: "ignore" });
const exited = once(photon, "exit");
try {
  for (let tries = 0; !(await photonReady(url).catch(() => false)); tries++) {
    if (tries === 300 || photon.exitCode !== null) throw new Error("The new build didn't start");
    await delay(100);
  }
  await Promise.all([
    ...LOOKUPS.map(async ([typed, expected]) => {
      const [first] = await findPlaces(url, typed);
      const got = first && [first.name, first.city, first.state].filter(Boolean).join(", ");
      if (got !== expected) throw new Error(`${typed} found ${got}, not ${expected}`);
    }),
    (async () => {
      const butlers = (await findPlaces(url, "Butler, OK")).filter(({ name }) => name === "Butler");
      if (new Set(butlers.map(({ county }) => county)).size < 2)
        throw new Error("The two Butlers in Oklahoma need their counties");
    })(),
  ]);
} finally {
  photon.kill();
  await exited;
}

function point(link: string, target: string) {
  rmSync(join(out, `${link}.next`), { force: true }); // A stopped run can leave one.
  symlinkSync(target, join(out, `${link}.next`));
  renameSync(join(out, `${link}.next`), join(out, link));
}
if (existsSync(join(out, "current"))) point("previous", readlinkSync(join(out, "current")));
point("current", join("builds", name));
console.log(`Ready in ${build}. Restart Photon to use it.`);
