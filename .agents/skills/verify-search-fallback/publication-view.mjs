export const title = "Publication and a player request";

export const state = (v) => ({
  Publication: v.published < v.revision
    ? "Changes pending"
    : v.generation === 0
      ? "No verified generation"
      : "Changes published",
  Request: {
    new: "Before the request",
    ready: "Generation read",
    compiled: "Search compiled",
    answered: "Daemon answered",
    postgres: "Use Postgres",
    unavailable: "Daemon unavailable",
  }[v.client],
});

const labels = {
  SaveImport: "an import commits",
  LegacyAdvance: "an older publisher advances without a new generation",
  ReadChange: "the publisher reads the revision",
  ChooseStandby: "the spare matches the published file and takes over",
  RestartStandby: "the other reader loads the installed file",
  CheckBase: "the publisher checks the old snapshot",
  LoadCandidate: "the daemon loads the candidate",
  CheckCandidate: "the publisher checks the candidate on the socket",
  Install: "the publisher moves the file into place",
  ReloadInstalled: "the daemon reloads the installed file",
  CheckInstalled: "the publisher checks the installed generation on the socket",
  Acknowledge: "Postgres records the confirmed revision and dates covered imports",
  StopPublisher: "the publisher stops",
  Restart: "the daemon restarts on the installed file",
  OwnerReload: "the owner reloads a copy of the initial snapshot",
  ReadPublication: "the client checks the published generation",
  UseTables: "the client compiles the search",
  DaemonFailure: "the daemon call fails",
  Finished: "the run ends",
};

export const step = (action, _from, to) => {
  if (action === "StandbyCall") {
    return to.client === "answered" ? "the spare matches" : "the spare rejects the generation";
  }
  if (action === "DaemonCall") {
    return to.client === "answered" ? "the generation matches" : "the daemon rejects the generation";
  }
  return labels[action];
};
