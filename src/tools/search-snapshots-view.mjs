const search = (v, s) => {
  const pc = v.pc[s];
  const tables = v.tables[s];
  if (pc === "idle") return "Not searching";
  if (pc === "needTables" || pc === "waitTables") return "Reading the tables";
  if (pc === "compiled" || pc === "waitReply") {
    return tables.cid === v.current.cid
      ? "Searching, tables match the daemon"
      : "Searching, tables older than the daemon";
  }
  if (pc === "answered") return "The daemon answered";
  if (pc === "postgres") return "Postgres answered";
  return "Timed out";
};

const snapshot = (v) => {
  if (!v.up) return "Daemon stopped";
  if (v.disk.cid !== v.current.cid) return "New file written, daemon on the old one";
  return v.current.cid === 1 ? "Daemon on the first snapshot" : "Daemon on a newer snapshot";
};

export const title = "A search while the snapshot is rewritten";

export const state = (v) => {
  const searches = Object.keys(v.pc).sort();
  const regions = searches.map((s) => [
    searches.length > 1 ? `Search ${s}` : "Search",
    search(v, s),
  ]);
  return { ...Object.fromEntries(regions), Snapshot: snapshot(v) };
};

const labels = {
  ClockTicks: "the clock moves on",
  ClockStepsBack: "the clock steps back",
  TakesLock: "a writer takes the snapshot lock",
  WritesSnapshot: "a writer renames a new snapshot over the file",
  ReleasesLock: "the writer releases the lock",
  AsksReload: "the writer asks the daemon to reload",
  ReloadOpens: "the daemon opens the file at the path",
  ReloadStores: "the daemon swaps to the file it opened",
  DaemonStops: "the daemon stops",
  DaemonStarts: "the daemon starts on the file",
  SearchStarts: "a player searches",
  ReadsTables: "the client asks for the tables",
  TablesArrive: "the tables arrive",
  GetsTables: "the client compiles the search",
  SendsCall: "the client sends a call",
  GetsOkReply: "the daemon answers the call",
  GetsStaleReply: "the daemon refuses: stale generation",
  TablesFail: "the tables read fails",
  FallsBack: "the daemon is busy or slow",
  TimesOut: "the search runs out of time",
  SocketCloses: "the socket closes",
  Finished: "nothing is left to do",
};

export const step = (action) => labels[action];
