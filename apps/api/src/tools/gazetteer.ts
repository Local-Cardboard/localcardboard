// Rebuild data/places.tsv from apps/api with unzip installed.
//   node --import tsx src/tools/gazetteer.ts
// Before changing the year and both SHA-256 hashes, review the new edition's
// columns, name endings, typedNames overrides and terms in data/source-terms.json.
// Check the diff, then test lookup and how a new choice changes nearby shops.
//   npm test -- test/places-endpoint.test.ts test/shops-endpoint.test.ts
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHttpClient, withDownloadFolder } from "@/lib/http-client";

const base = "https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2024_Gazetteer/";
const client = createHttpClient();

await withDownloadFolder("gazetteer", async (folder) => {
  async function rows(file: string, sha256: string) {
    const path = join(folder, file);
    await client.download(base + file, path, { sha256, maxBytes: 2_000_000 });
    const text = execFileSync("unzip", ["-p", path], { encoding: "utf8", maxBuffer: 10_000_000 });
    return text
      .trimEnd()
      .split("\n")
      .slice(1)
      .map((row) => row.trimEnd().split("\t"));
  }

  const cities = await rows(
    "2024_Gaz_place_national.zip",
    "cf262fc92b2326f7a8c62a89d156a60eb17d64d6d35f7a62310c43bb08972c06",
  );
  const zips = await rows(
    "2024_Gaz_zcta_national.zip",
    "7b85c04a131672f58b38a950eb82855d5fd4054f0bd9bc3f69aa28897a714e3d",
  );
  // Keep the actual name in Oklahoma City city and the like.
  const suffix =
    / (?:city and borough|city|town|village|borough|CDP|municipality|comunidad|zona urbana|metro township|corporation|unified government|consolidated government|urban county|metropolitan government|metro government)$/;
  const typedNames = new Map([
    ["Nashville-Davidson\tTN", "Nashville"],
    ["Urban Honolulu\tHI", "Honolulu"],
    ["Lexington-Fayette\tKY", "Lexington"],
    ["Boise City\tID", "Boise"],
    ["Augusta-Richmond County\tGA", "Augusta"],
    ["Athens-Clarke County\tGA", "Athens"],
    ["Macon-Bibb County\tGA", "Macon"],
    ["San Buenaventura (Ventura)\tCA", "Ventura"],
    ["El Paso de Robles (Paso Robles)\tCA", "Paso Robles"],
    ["Butte-Silver Bow\tMT", "Butte"],
    ["Anaconda-Deer Lodge County\tMT", "Anaconda"],
    ["Lynchburg, Moore County\tTN", "Lynchburg"],
    ["Hartsville/Trousdale County\tTN", "Hartsville"],
    ["Cusseta-Chattahoochee County\tGA", "Cusseta"],
    ["Islamorada, Village of Islands\tFL", "Islamorada"],
    ["Agawam Town\tMA", "Agawam"],
    ["Amherst Town\tMA", "Amherst"],
    ["Barnstable Town\tMA", "Barnstable"],
    ["Braintree Town\tMA", "Braintree"],
    ["Bridgewater Town\tMA", "Bridgewater"],
    ["Franklin Town\tMA", "Franklin"],
    ["North Attleborough Town\tMA", "North Attleborough"],
    ["Palmer Town\tMA", "Palmer"],
    ["Randolph Town\tMA", "Randolph"],
    ["Southbridge Town\tMA", "Southbridge"],
    ["West Springfield Town\tMA", "West Springfield"],
    ["Weymouth Town\tMA", "Weymouth"],
    ["Winthrop Town\tMA", "Winthrop"],
  ]);
  const unused = new Set(typedNames.keys());
  const lines = cities.map((row) => {
    const name = row[3]!.replace(/ \(balance\)$/, "").replace(suffix, "");
    const censusPlace = name + "\t" + row[0];
    unused.delete(censusPlace);
    const typed = typedNames.get(censusPlace) ?? name;
    if (typed.includes(","))
      throw new Error(`A comma ends the city name in a lookup. Rename ${name}, ${row[0]}`);
    return [typed, row[0], row[10], row[11]].join("\t");
  });
  if (unused.size)
    throw new Error(`No Census row to rename: ${[...unused].join("; ").replaceAll("\t", ", ")}`);
  for (const row of zips) lines.push([row[0], "", row[5], row[6]].join("\t"));
  await writeFile(
    new URL("../../data/places.tsv", import.meta.url),
    lines.sort().join("\n") + "\n",
  );
});
