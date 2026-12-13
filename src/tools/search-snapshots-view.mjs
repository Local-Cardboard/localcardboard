const search = (v, s) => {
  const pc = v.pc[s];
  const tables = v.tables[s];
  if (pc === "idle") return "Not searching";
  if (pc === "needTables" || pc === "waitTables") return "Reading the tables";
  if (pc === "compiled" || pc === "waitReply") {
    return tables.cid === v.current.cid
      ? "Searching, tables match the daemon"
      : "Searching, tables from a snapshot the daemon left";
  }
  if (pc === "answered") return "The daemon answered";
  if (pc === "postgres") return "Postgres answered";
  return "Timed out";
};

const snapshot = (v) => {
  if (!v.up) return "Daemon stopped";
  const path = v.current.path;
  const multi = Object.keys(v.disk).length > 1;
  const at = multi ? ` at path ${path}` : "";
  if (v.header[path] === "missing") return `Daemon on a file since deleted${at}`;
  if (v.header[path] === "unreadable") return `Daemon on a file that no longer opens${at}`;
  if (v.disk[path].cid !== v.current.cid) {
    const finished = Object.values(v.wpc).every(
      (stage) => stage === "done" || stage === "reloaded",
    );
    if (finished) return `Reload ended${at}, daemon still on the old snapshot`;
    return `New file written${at}, daemon on the old one`;
  }
  if (multi) return `Daemon on the current file${at}`;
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
  InstallsCandidate: "the publisher moves the loaded snapshot into place",
  FileBecomesUnavailable: "a snapshot file is deleted or stops opening",
  HeaderReadableAgain: "the file opens again",
  TakesLock: "a writer takes the lock of the path it writes",
  WritesSnapshot: "a writer renames a new snapshot over its file",
  StockReadFails: "update-stock can't read the old file and stops",
  MintFails: "the random source fails, so the writer stops",
  ReleasesLock: "the writer releases the lock",
  AsksReload: "the writer asks the daemon to reload its path",
  ReloadNotSent: "the writer cannot connect, so the daemon keeps its snapshot",
  ReloadOpens: "the daemon opens the file at the path it was asked for",
  ReloadFails: "the file doesn't open, so the daemon keeps its snapshot",
  ReloadStores: "the daemon swaps to the file it opened",
  DaemonStops: "the daemon stops",
  DaemonStarts: "the daemon starts on a path's file",
  SocketCloses: "the socket closes",
  SearchStarts: "a player searches",
  ReadsTables: "the client asks for the tables",
  TablesArrive: "the tables arrive",
  GetsTables: "the client compiles the search",
  TablesFail: "the tables read fails",
  SendsCall: "the client sends a call",
  GetsOkReply: "the daemon answers the call",
  RejectsGeneration: "the client or daemon rejects the generation",
  FallsBack: "the client sends the search to Postgres",
  TimesOut: "the search runs out of time",
  Finished: "nothing is left to do",
};

export const step = (action) => labels[action];
