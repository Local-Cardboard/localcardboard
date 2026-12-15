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
  const lines = cities.map((row) => {
    const name = row[3]!.replace(/ \(balance\)$/, "").replace(suffix, "");
    return [name, row[0], row[10], row[11]].join("\t");
  });
  for (const row of zips) lines.push([row[0], "", row[5], row[6]].join("\t"));
  await writeFile("data/places.tsv", lines.sort().join("\n") + "\n");
});
