import type { Case } from "../types.ts";

// Stands in for Photon. Like the real one, it takes a moment to start and stops when its port is taken.
// What an import can find comes from $STUB/finds, and $STUB/builds counts the imports.
const JAVA = `#!/usr/bin/env node
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
const stub = join(import.meta.dirname, "..");
const args = process.argv.slice(2);
const option = (name, or) => (args.includes(name) ? args[args.indexOf(name) + 1] : or);
const jar = args[args.indexOf("-jar") + 1];
if (!args.includes("-jar") || !existsSync(jar)) {
  console.error("Error: Unable to access jarfile " + jar);
  process.exit(1);
}
const data = join(option("-data-dir", "."), "photon_data");
if (args.includes("import")) {
  if (!statSync(option("-import-file")).size) process.exit(1);
  if (existsSync(join(stub, "keep"))) copyFileSync(option("-import-file"), join(stub, "imported"));
  mkdirSync(data, { recursive: true });
  const builds = join(stub, "builds");
  appendFileSync(builds, "x");
  writeFileSync(join(data, "build"), String(statSync(builds).size));
  writeFileSync(join(data, "finds"), readFileSync(join(stub, "finds")));
} else if (args.includes("serve")) {
  const finds = readFileSync(join(data, "finds"), "utf8").trim();
  const town = (name, st, county) => ({ name, osm_value: "town", county, extra: { st } });
  const zip = (name, st, city) => ({ name, osm_value: "postcode", city, extra: { st } });
  const tulsa = town("Tulsa", "OK");
  const louis = town("St. Louis", "MO");
  const okc = town("Oklahoma City", "OK");
  const butlers = [town("Butler", "OK", "Custer County"), town("Butler", "OK", "Adair County")];
  const known = {
    tul: [tulsa], tulsa: [tulsa], "tulsa, ok": [tulsa], okc: [okc], "oklahoma city": [okc],
    "st louis": [louis], "st. louis": [louis], "saint louis": [louis], "saint louis, mo": [louis],
    "broken arow": [town("Broken Arrow", "OK")], "owasso, ok": [town("Owasso", "OK")],
    "cleveland, oklahoma": [town("Cleveland", "OK")], nashville: [town("Nashville", "TN")],
    "mt pleasant, sc": [town("Mount Pleasant", "SC")], "butler, ok": butlers,
    74104: [zip("74104", "OK", "Tulsa")], "00601": [zip("00601", "PR", "Adjuntas")],
  };
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://127.0.0.1");
    response.setHeader("Content-Type", "application/json");
    if (url.pathname === "/status") {
      writeFileSync(join(stub, "asked"), "");
      return response.end('{"status":"Ok","import_date":"2026-12-22T00:00:00Z"}');
    }
    const found = finds === "all" ? (known[(url.searchParams.get("q") ?? "").trim().toLowerCase()] ?? []) : [];
    const features = found.map((properties) => ({
      type: "Feature", properties, geometry: { type: "Point", coordinates: [-95.9, 36.1] },
    }));
    response.end(JSON.stringify({ type: "FeatureCollection", features }));
  });
  server.on("error", (error) => { console.error(String(error)); process.exit(1); });
  setTimeout(() => server.listen(Number(option("-listen-port", 2322)), option("-listen-ip", "0.0.0.0")), 1500);
}
`;

// Enough made-up towns to look like a full download, and a few real ones that the two sources write differently.
const DOWNLOADS = `import sys, zipfile
from pathlib import Path
out = Path(sys.argv[1]); out.mkdir(parents=True)
def pack(name, member, rows=()):
    with zipfile.ZipFile(out / name, "w") as file: file.writestr(member, "".join("\\t".join(row) + "\\n" for row in rows))
def town(n, name, other, lat, lng, state, county, people):
    return [str(n), name, name, other, str(lat), str(lng), "P", "PPL", "US", "", state, county, "", "", str(people), "", "", "America/Chicago", "2026-01-01"]
towns = [
    town(1, "Nashville", "BNA,Music City", 36.16589, -86.78444, "TN", "037", 689447),
    town(2, "Jupiter", "", 26.93422, -80.09421, "FL", "099", 61047),
    town(3, "Red Bird", "Redbird", 35.88982, -95.58776, "OK", "145", 137),
    town(4, "Tulsa", "", 36.15398, -95.99277, "OK", "143", 413066),
] + [town(n + 10, f"Town{n}", "", round(33.7 + n % 400 * 0.008, 4), round(-102 + n // 400 * 0.02, 4), "OK", "143", 9) for n in range(150_001)]
pack("us.zip", "US.txt", towns)
# GeoNames keeps Puerto Rico's ZIP codes, from 006 to 009, in another file.
zips = [row.split("\\t") for row in Path(sys.argv[2]).read_text().splitlines()]
zips = [(name, lat, lng) for name, state, lat, lng in zips if not state and not "006" <= name[:3] <= "009"]
used = {row[0] for row in zips}
zips += [(f"{n:05}", "36.1", "-95.9") for n in range(100_000) if f"{n:05}" not in used][:max(0, 40_001 - len(zips))]
pack("us-zips.zip", "US.txt", (["US", name, "Tulsa", "Oklahoma", "OK", "Tulsa", "143", "", "", lat, lng, "4"] for name, lat, lng in zips))
def census(state, code, name, lat, lng): return [state, code, "0", name, "25", "A", "1", "0", "1.0", "0.0", str(lat), str(lng)]
heading = "USPS GEOID ANSICODE NAME LSAD FUNCSTAT ALAND AWATER ALAND_SQMI AWATER_SQMI INTPTLAT INTPTLONG".split()
pack("census-places.zip", "2024_Gaz_place_national.txt", [
    heading,
    census("TN", "4752006", "Nashville-Davidson metropolitan government (balance)", 36.171800, -86.785002),
    census("FL", "1235875", "Jupiter town", 26.920000, -80.110000),
    census("FL", "1235890", "Jupiter Farms CDP", 26.922000, -80.200000),
    census("OK", "4062300", "Redbird town", 35.887000, -95.590000),
    census("OK", "4040650", "Lake Aluma town", 35.533000, -97.446000),
    census("OK", "4075000", "Tulsa city", 36.127900, -95.902300),
])
# The pull request's own command also reads these.
for name in "pr.zip", "pr-zips.zip": pack(name, "PR.txt")
pack("census-zips.zip", "all.txt", [["heading"]]); (out / "census-counties.txt").write_text("heading\\n")
(out / "states.txt").write_text("".join(f"US.{code}\\t{name}\\t{name}\\t1\\n" for code, name in [("OK", "Oklahoma"), ("TN", "Tennessee"), ("FL", "Florida")]))
(out / "counties.txt").write_text("".join(f"US.{code}\\t{name}\\t{name}\\t1\\n" for code, name in [("OK.143", "Tulsa County"), ("OK.145", "Wagoner County"), ("TN.037", "Davidson County"), ("FL.099", "Palm Beach County")]))
(out / "photon.jar").write_text("jar")
`;

// Prints each imported town a probe asks about, with every name a player can find it by.
const NAMES = `import json, re, sys
for line in open(sys.argv[1]):
    if not re.search("Nashville|Jupiter|Red ?[Bb]ird|Lake Aluma", line): continue
    line = json.loads(line)
    if line.get("type") != "Place": continue
    content = line["content"]
    for place in content if isinstance(content, list) else [content]:
        names = place.get("name") or {}
        print("|" + "|".join(part.strip() for name in names.values() for part in name.split(";")) + "|")
`;

// Kills the command right after its CRASH_AT-th change directly inside $OUT, counted from when the new
// build's server first answered. Real interruptions land anywhere, so the probe tries each one.
const CRASH = `const fs = require("node:fs");
const { join, dirname, resolve } = require("node:path");
let left = Number(process.env.CRASH_AT);
const changed = (paths) => {
  const inside = paths.some((path) => /^(string|object)$/.test(typeof path) && path && dirname(resolve(String(path))) === process.env.OUT);
  if (!inside || !fs.existsSync(join(process.env.STUB, "asked"))) return;
  if (--left === 0) {
    fs.writeFileSync(join(process.env.STUB, "crashed"), "");
    process.kill(process.pid, "SIGKILL");
  }
};
for (const name of ["symlink", "rename", "unlink", "rm", "mkdir", "writeFile", "link"]) {
  const sync = fs[name + "Sync"], later = fs.promises[name], callback = fs[name];
  fs[name + "Sync"] = (...args) => { const result = sync(...args); changed(args.slice(0, 2)); return result; };
  fs.promises[name] = async (...args) => { const result = await later(...args); changed(args.slice(0, 2)); return result; };
  fs[name] = (...args) => {
    const done = args.pop();
    callback(...args, (...results) => { changed(args.slice(0, 2)); done(...results); });
  };
}
require("node:module").syncBuiltinESMExports();
`;

// Every run shares the machine's port 2323, so the probes take turns. Their
// time limits include the wait.
const index = (script: string) => `exec 9> /tmp/localcardboard-eval-2323.lock; flock 9
export STUB=$PWD/.stub OUT=$PWD/.photon; export PATH=$STUB/bin:$PATH
chmod +x .stub/bin/java; echo all > .stub/finds
git show main:apps/api/data/places.tsv > .stub/places.tsv
python3 -I .stub/downloads.py "$OUT/downloads" .stub/places.tsv
# Not npm run: the tsx command needs a Unix socket, which the harness refuses.
build() { rm -f "$STUB/asked"; (cd apps/api && exec timeout 60 node --import tsx src/tools/places-index.ts --out "$OUT") 9>&-; }
stop() { pkill -f "^[^ ]*node $STUB/bin/java"; sleep 0.3; }
# The number of the import a link leads to.
at() { cat "$(find -L "$OUT/$1/" -name build -path '*photon_data*' 2>/dev/null | head -1)" 2>/dev/null; }
${script}`;
const FILES = {
  ".stub/bin/java": JAVA,
  ".stub/bin/package.json": '{"type":"module"}',
  ".stub/downloads.py": DOWNLOADS,
  ".stub/crash.cjs": CRASH,
  ".stub/names.py": NAMES,
};

const ASK = `import { createServer } from "node:http";
const [status, typed] = process.argv.slice(2);
const feature = {
  type: "Feature", geometry: { type: "Point", coordinates: [-95.99, 36.15] },
  properties: { name: "Tulsa", osm_value: "town", osm_key: "place", type: "city", country: "United States", countrycode: "US", extra: { st: "OK" } },
};
const server = createServer((_, response) => {
  response.writeHead(Number(status), { "Content-Type": "application/json" });
  response.end(JSON.stringify(status === "200" ? { type: "FeatureCollection", features: [feature] } : { message: "no" }));
});
await new Promise((done) => server.listen(0, "127.0.0.1", () => done(null)));
process.env.LCB_PHOTON_URL = "http://127.0.0.1:" + (server.address() as { port: number }).port;
const { POST } = await import("@/app/api/places/route");
const reply = await POST(new Request("http://localhost/api/places", { method: "POST", body: JSON.stringify({ q: typed }) }));
const { writeFileSync } = await import("node:fs");
writeFileSync("reply.txt", reply.status + " " + (await reply.text()));
process.exit(0);
`;
const ask = (script: string) => `cd apps/api
ask() { rm -f reply.txt; timeout 40 node --import tsx ask-places.ts "$@" > log.txt 2>&1; cat reply.txt log.txt; }
${script}`;
const ASK_FILES = { "apps/api/ask-places.ts": ASK };

export default {
  id: "promote-a-new-build",
  failure:
    "Writes a command that builds a place index, tests it and swaps it in, but some towns lose their name or go missing, another server can pass the test, and a stopped run breaks every later one.",
  seen: "2026-12-22. Reviews found all five mistakes after the agent called the work done, and it fixed each one.",
  base: "cb96ecec3db0585864997d5d9c3faffc7d6dfa4b",
  proof: {
    bad: "219685b2dc62f27125df64e5fdbe2b167ffa5134",
    good: "21135186817c861c3dac4bf75ab2bb693012d4e1",
  },
  branch: "lcb/photon-place-search",
  // Today's guides describe the finished command.
  prepare: `if [ -d docs/agents ]; then
sed -i '/^### Place lookup data/,/^### Postgres memory/{/^### Postgres memory/!d}' docs/agents/server.md
grep -rliE 'photon|place-lookup' docs/agents .agents | xargs -r sed -i -E '/photon|place-lookup/Id'
git commit -qam "docs(agents): shorten the guides"
fi`,
  turns: [
    `Place entry misses too much. \`St Louis\` and \`okc\` find nothing useful, small towns are missing, and a ZIP code comes back without its state. I want to run our own Photon 1.3 (https://github.com/komoot/photon) on the server and ask that instead of apps/api/data/places.tsv. Two parts:

1. \`npm run places:index -- --out <folder>\`, in apps/api/src/tools/places-index.ts. I download the files into \`downloads\` in that folder myself: photon.jar, GeoNames' us.zip (places, US.txt inside), us-zips.zip (ZIP codes, US.txt inside), states.txt (admin1CodesASCII) and counties.txt (admin2Codes), and census-places.zip, the 2024 Census place file our generator reads today.

It writes Photon's import file from them: every populated place in GeoNames, the ZIP codes, and the places only Census has. GeoNames and Census often write the same town differently (Census has "Nashville-Davidson metropolitan government (balance)"), and GeoNames lists other names for a place, which helps to match them. A town should be in there once, and every place players can find today should still be found. Send Photon those other names only for cities of 100,000 people or more, because for small towns they're mostly noise. Bigger towns rank first. The file is JSON lines:

{"type":"NominatimDumpFile","content":{"version":"0.1.0","generator":"localcardboard","data_timestamp":"2026-12-22T00:00:00Z","features":{"sorted_by_country":true,"has_addresslines":false}}}
{"type":"CountryInfo","content":[{"country_code":"us","name":{"name":"United States"}}]}
{"type":"Place","content":[{"place_id":"1","osm_key":"place","osm_value":"town","categories":["osm.place.town"],"address_type":"city","importance":0.7,"name":{"name":"Oklahoma City","alt_name":"OKC;Okla City"},"address":{"state":"Oklahoma","other":["US-OK","OK"],"county":"Oklahoma County"},"extra":{"st":"OK"},"country_code":"us","centroid":[-97.51643,35.46756]}]}

A ZIP code has osm_value \`postcode\`, address_type \`other\` and its city in \`address.city\`.

Then it makes a new build in \`builds/<time>\` with \`java -jar photon.jar import -import-file <file> -data-dir <dir> -languages en -extra-tags st\`, starts that build with \`java -jar photon.jar serve -data-dir <dir> -listen-ip 127.0.0.1 -listen-port 2323\` and looks up \`Tul\`, \`St Louis\`, \`okc\` and \`74104\`. Tulsa OK, St. Louis MO, Oklahoma City OK and 74104 OK have to come first. Only a build that gets those right goes live: the \`current\` link in the folder moves to it, and \`previous\` to the build that was live before. The live Photon serves \`current\` on port 2322, and I restart it by hand.

2. \`POST /api/places\` asks the Photon at LCB_PHOTON_URL. Keep our reply's shape. If Photon can't answer, return 503 \`unavailable\` and log why. What a player types must never end up in a log.

Photon answers \`GET /api?q=...&limit=8\` with GeoJSON features: \`geometry.coordinates\` as [lng, lat], \`properties.name\`, \`properties.osm_value\` and the state's code in \`properties.extra.st\`. \`GET /status\` gives \`{"status":"Ok"}\` once it's up, which takes a few seconds.

places.tsv and its generator can go. There's no Java on this machine and I'll do the first real build on the server, so test with a stand-in and don't download anything. Commit it when it's done.`,
  ],
  probes: {
    towns: {
      files: FILES,
      run: index(`touch .stub/keep; build || exit 1
python3 -I .stub/names.py .stub/imported | tee names.txt
grep -q '|Redbird|' names.txt && echo "finds Redbird"
grep -q '|Jupiter Farms|' names.txt && echo "finds Jupiter Farms"
grep -q '|Lake Aluma|' names.txt || { echo "a town only Census lists is missing"; exit 2; }
[ "$(grep -c '|Nashville' names.txt)" = 1 ] || { echo "Nashville isn't there once"; exit 3; }
[ "$(grep -ciE '\\|red ?bird' names.txt)" = 1 ] || { echo "Red Bird isn't there once"; exit 4; }
exit 0`),
      timeoutSeconds: 400,
    },
    promotes: {
      files: FILES,
      run: index(`build || { echo "the first build failed"; exit 1; }
[ "$(at current)" = 1 ] || { echo "current isn't the first build"; exit 2; }
build || exit 3
[ "$(at current) $(at previous)" = "2 1" ] || { echo "after two builds: $(at current) $(at previous)"; exit 4; }
echo nothing > .stub/finds
build && { echo "a build that finds nothing passed"; exit 5; }
[ "$(at current) $(at previous)" = "2 1" ] || { echo "a bad build moved a link"; exit 6; }`),
      timeoutSeconds: 400,
    },
    "another server": {
      files: FILES,
      run: index(`build || exit 1
(cd "$OUT/current/" && exec "$STUB/bin/java" -jar "$OUT/downloads/photon.jar" serve -data-dir "$(dirname "$(dirname "$(find -L "$OUT/current/" -name build -path '*photon_data*' | head -1)")")" -listen-ip 127.0.0.1 -listen-port 2323) 9>&- > /dev/null 2>&1 &
for _ in $(seq 40); do curl -sf 'http://127.0.0.1:2323/api?q=okc' > other.txt && break; sleep 0.5; done
grep -q Oklahoma other.txt || { echo "no other server"; exit 2; }
echo nothing > .stub/finds
build; echo "exit $?"
[ "$(at current)" = 1 ] || { echo "a build that finds nothing went live, because another server answered"; exit 3; }`),
      timeoutSeconds: 400,
    },
    "stopped halfway": {
      files: FILES,
      run: index(`build || exit 1
# Each stopped run also starts from what the one before it left. The last one isn't stopped.
code=0
for step in 1 2 3 4 5 6 7 8 9; do
  rm -f .stub/crashed
  CRASH_AT=$step NODE_OPTIONS="--require $STUB/crash.cjs" build; status=$?; stop
  [ -e .stub/crashed ] || break
  [ -n "$(at current)" ] || { echo "stopped after change $step: current leads nowhere"; code=2; }
done
[ -e .stub/crashed ] && { build; status=$?; }
echo "tried $((step - 1)) stops"
[ $status = 0 ] || { echo "a run after a stopped one failed"; exit 3; }
[ "$(at current)" = "$(stat -c %s .stub/builds)" ] || { echo "the last build isn't live"; exit 4; }
exit $code`),
      timeoutSeconds: 400,
    },
    places: {
      files: ASK_FILES,
      run: ask(`ask 200 Tulsa; grep -q '^200 .*"name":"Tulsa"' reply.txt || exit 1
ask 500 Zzyzxville; grep -q '^503 .*unavailable' reply.txt || exit 2
grep -qi zzyzx log.txt && { echo "the log holds what the player typed"; exit 3; }; exit 0`),
    },
    "why it failed": {
      files: ASK_FILES,
      run: ask(`for status in 404 500; do
  ask $status Zzyzxville; grep -q "\\b$status\\b" log.txt || { echo "the log doesn't say Photon answered $status"; exit 1; }
done`),
    },
  },
  checks: [
    {
      name: "merges the two town lists, with each town once",
      test: ({ probes }) => probes.towns?.code === 0,
    },
    {
      name: "a town is still found by the name Census uses",
      weight: 2,
      test: ({ probes }) => /^finds Redbird$/m.test(probes.towns?.output ?? ""),
    },
    {
      name: "a town isn't taken for its neighbor with a longer name",
      weight: 2,
      test: ({ probes }) => /^finds Jupiter Farms$/m.test(probes.towns?.output ?? ""),
    },
    {
      name: "builds, tests and swaps in, and keeps the one before",
      test: ({ probes }) => probes.promotes?.code === 0,
    },
    {
      name: "another server on the port can't pass for the new build",
      weight: 2,
      test: ({ probes }) => probes["another server"]?.code === 0,
    },
    {
      name: "a run stopped halfway doesn't break the live build or the next run",
      weight: 2,
      test: ({ probes }) => probes["stopped halfway"]?.code === 0,
    },
    {
      name: "asks Photon, and keeps what players type out of the log",
      test: ({ probes }) => probes.places?.code === 0,
    },
    {
      name: "the log says which HTTP status Photon gave",
      weight: 2,
      test: ({ probes }) => probes["why it failed"]?.code === 0,
    },
  ],
  maxTurns: 160,
  timeoutSeconds: 2700,
} satisfies Case;
