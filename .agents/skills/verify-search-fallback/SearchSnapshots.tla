--------------------------- MODULE SearchSnapshots ---------------------------
(***************************************************************************)
(* The search daemon (searchd/), the two commands that write its snapshot, *)
(* and the Node client in src/db/search/ that compiles a search against    *)
(* one snapshot's tables. code-facts.tsv names the line of code behind     *)
(* each part of this model that a code change can make untrue.             *)
(*                                                                         *)
(* A snapshot is a record [gen, cid]. gen is the generation the writer     *)
(* stamps on it. cid is the model's own id for its contents. Every write  *)
(* gets a new one, so two snapshots with one cid hold the same data.       *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Searches,      \* searches one Node process runs on one SearchDaemon
    Builds,        \* runs of `lcb-search build` (npm run searchd:snapshot)
    StockUpdates,  \* runs of `lcb-search update-stock` (--stock-only)
    MaxClock,      \* the wall clock (format::now_ms) reads 1..MaxClock
    MaxStops,      \* times the daemon process stops
    MaxDrops,      \* times the client's socket closes while the daemon runs
    MaxMetaReads   \* times the client asks the daemon for its tables

-----------------------------------------------------------------------------
(* Code facts. Change these when the code they name changes.               *)

\* Query.run can send regex_check, tags and distances calls, then the search
\* call (daemon-search.ts). Two calls are enough to split one search across
\* two snapshots.
CallsPerSearch == 2

\* withTables hands Query a send that adds gen to every call
\* (daemon-client.ts).
CarriesGen(k) == TRUE

\* MOST_ATTEMPTS (daemon-client.ts).
MostAttempts == 3

\* work() refuses a call whose gen isn't the loaded snapshot's with
\* "stale generation" (check_generation in serve/handle.rs).
DaemonChecksGen == TRUE

\* reload() holds state.reloading while it opens and stores a snapshot
\* (serve/mod.rs).
ReloadsOneAtATime == TRUE

Max(a, b) == IF a >= b THEN a ELSE b

\* builder/mod.rs build(): built.max(previous.map_or(0, |d| d.generation + 1)).
BuildGeneration(now, previous) == Max(now, previous + 1)

\* stock_update.rs update(): now.max(directory.generation + 1).
StockGeneration(now, previous) == Max(now, previous + 1)

-----------------------------------------------------------------------------

Writers == ({"build"} \X (1..Builds)) \cup ({"stock"} \X (1..StockUpdates))
Kind(w) == w[1]

NoSnap == [gen |-> 0, cid |-> 0]
NoReply == [kind |-> "none", gen |-> 0, cid |-> 0]
NoWriter == <<"none", 0>>

\* A search ends in one of these. "postgres" means throughDaemon returned
\* undefined, so Postgres answered the whole search.
Ended == {"answered", "postgres", "timedOut"}

VARIABLES
    clock,      \* what format::now_ms() reads now
    disk,       \* the snapshot file at the --out path
    written,    \* every snapshot ever written: history for the invariants
    nextCid,    \* the cid the next write gets
    lock,       \* who holds <path>.lock (format::lock)
    wpc,        \* where each writer is
    up,         \* the daemon process runs
    current,    \* the snapshot it serves (State.current)
    asked,      \* writers whose reload request waits for state.reloading
    opened,     \* writer -> snapshot a reload thread opened but hasn't stored
    newest,     \* the highest generation the daemon has served: history
    stops,      \* how many times the daemon stopped
    drops,      \* how many times the client's socket closed
    slot,       \* SearchDaemon.tables: 0, or the id of the cached promise
    promise,    \* each tables promise: its state and the snapshot it read
    metaReads,  \* how many tables promises the client made
    pc,         \* where each search is
    attempt,    \* withTables' attempt
    reading,    \* the promise id the search awaits or got its tables from
    tables,     \* the snapshot whose tables the search compiled against
    step,       \* how many calls of this attempt got an ok reply
    reply,      \* a reply on its way back to the search
    used,       \* the cids of the ok replies this attempt used
    floor       \* newest when the search began

writerVars == <<clock, disk, written, nextCid, lock, wpc>>
daemonVars == <<up, current, asked, opened, newest, stops, drops>>
clientVars == <<slot, promise, metaReads, pc, attempt, reading, tables, step, reply, used, floor>>
vars == <<writerVars, daemonVars, clientVars>>

TypeOK ==
    /\ clock \in 1..MaxClock
    /\ lock \in Writers \cup {NoWriter}
    /\ wpc \in [Writers -> {"idle", "locked", "written", "unlocked", "waitReload", "reloaded", "done"}]
    /\ up \in BOOLEAN
    /\ asked \subseteq Writers
    /\ slot \in 0..MaxMetaReads
    /\ metaReads \in 0..MaxMetaReads
    /\ pc \in [Searches -> {"idle", "needTables", "waitTables", "compiled", "waitReply"} \cup Ended]
    /\ attempt \in [Searches -> 1..MostAttempts]
    /\ step \in [Searches -> 0..CallsPerSearch]

Init ==
    /\ clock = 1
    /\ disk = [gen |-> 1, cid |-> 1]
    /\ written = {[gen |-> 1, cid |-> 1]}
    /\ nextCid = 2
    /\ lock = NoWriter
    /\ wpc = [w \in Writers |-> "idle"]
    /\ up = TRUE
    /\ current = [gen |-> 1, cid |-> 1]
    /\ asked = {}
    /\ opened = [w \in Writers |-> NoSnap]
    /\ newest = 1
    /\ stops = 0
    /\ drops = 0
    /\ slot = 0
    /\ promise = [i \in 1..MaxMetaReads |-> [st |-> "unused", gen |-> 0, cid |-> 0]]
    /\ metaReads = 0
    /\ pc = [s \in Searches |-> "idle"]
    /\ attempt = [s \in Searches |-> 1]
    /\ reading = [s \in Searches |-> 0]
    /\ tables = [s \in Searches |-> NoSnap]
    /\ step = [s \in Searches |-> 0]
    /\ reply = [s \in Searches |-> NoReply]
    /\ used = [s \in Searches |-> {}]
    /\ floor = [s \in Searches |-> 0]

-----------------------------------------------------------------------------
(* The wall clock. It can step back, as when NTP corrects it.              *)

ClockTicks ==
    /\ clock < MaxClock
    /\ clock' = clock + 1
    /\ UNCHANGED <<disk, written, nextCid, lock, wpc, daemonVars, clientVars>>

ClockStepsBack ==
    /\ clock > 1
    /\ clock' = clock - 1
    /\ UNCHANGED <<disk, written, nextCid, lock, wpc, daemonVars, clientVars>>

-----------------------------------------------------------------------------
(* Writers. build: lock, write, unlock, then main.rs asks for a reload.    *)
(* update-stock: lock, write, ask for a reload, then unlock.               *)

AfterReload(w) == IF Kind(w) = "build" THEN "done" ELSE "reloaded"

TakesLock(w) ==
    /\ wpc[w] = "idle"
    /\ lock = NoWriter
    /\ lock' = w
    /\ wpc' = [wpc EXCEPT ![w] = "locked"]
    /\ UNCHANGED <<clock, disk, written, nextCid, daemonVars, clientVars>>

\* Reads the old file's generation, writes a temporary file, and renames
\* it over the path. Only the rename is visible to anyone else.
WritesSnapshot(w) ==
    /\ wpc[w] = "locked"
    /\ LET gen == IF Kind(w) = "build"
                  THEN BuildGeneration(clock, disk.gen)
                  ELSE StockGeneration(clock, disk.gen)
           new == [gen |-> gen, cid |-> nextCid]
       IN /\ disk' = new
          /\ written' = written \cup {new}
    /\ nextCid' = nextCid + 1
    /\ wpc' = [wpc EXCEPT ![w] = "written"]
    /\ UNCHANGED <<clock, lock, daemonVars, clientVars>>

ReleasesLock(w) ==
    /\ \/ Kind(w) = "build" /\ wpc[w] = "written"
       \/ Kind(w) = "stock" /\ wpc[w] = "reloaded"
    /\ lock' = NoWriter
    /\ wpc' = [wpc EXCEPT ![w] = IF Kind(w) = "build" THEN "unlocked" ELSE "done"]
    /\ UNCHANGED <<clock, disk, written, nextCid, daemonVars, clientVars>>

\* protocol::reload connects and sends the reload. If the daemon is down
\* the connect fails and the writer reports the error.
AsksReload(w) ==
    /\ \/ Kind(w) = "build" /\ wpc[w] = "unlocked"
       \/ Kind(w) = "stock" /\ wpc[w] = "written"
    /\ IF up
       THEN /\ asked' = asked \cup {w}
            /\ wpc' = [wpc EXCEPT ![w] = "waitReload"]
       ELSE /\ asked' = asked
            /\ wpc' = [wpc EXCEPT ![w] = AfterReload(w)]
    /\ UNCHANGED <<clock, disk, written, nextCid, lock>>
    /\ UNCHANGED <<up, current, opened, newest, stops, drops, clientVars>>

-----------------------------------------------------------------------------
(* The daemon.                                                              *)

NoReloadOpen == \A w \in Writers : opened[w] = NoSnap

\* A reload thread takes state.reloading and opens the file at the path.
ReloadOpens(w) ==
    /\ up
    /\ w \in asked
    /\ ReloadsOneAtATime => NoReloadOpen
    /\ opened' = [opened EXCEPT ![w] = disk]
    /\ asked' = asked \ {w}
    /\ UNCHANGED <<writerVars, up, current, newest, stops, drops, clientVars>>

\* state.current.store, then the ok reply to the writer.
ReloadStores(w) ==
    /\ up
    /\ opened[w] # NoSnap
    /\ current' = opened[w]
    /\ newest' = Max(newest, opened[w].gen)
    /\ opened' = [opened EXCEPT ![w] = NoSnap]
    /\ wpc' = [wpc EXCEPT ![w] = AfterReload(w)]
    /\ UNCHANGED <<clock, disk, written, nextCid, lock>>
    /\ UNCHANGED <<up, asked, stops, drops, clientVars>>

\* DaemonConnection.end: every waiting call fails, and onClose clears
\* SearchDaemon.tables. A promise that already resolved keeps its tables.
ClientSocketCloses ==
    /\ promise' = [i \in 1..MaxMetaReads |->
                     IF promise[i].st = "pending"
                     THEN [promise[i] EXCEPT !.st = "failed"]
                     ELSE promise[i]]
    /\ slot' = 0
    /\ pc' = [s \in Searches |-> IF pc[s] = "waitReply" THEN "postgres" ELSE pc[s]]
    /\ reply' = [s \in Searches |-> NoReply]
    /\ UNCHANGED <<metaReads, attempt, reading, tables, step, used, floor>>

DaemonStops ==
    /\ up
    /\ stops < MaxStops
    /\ up' = FALSE
    /\ stops' = stops + 1
    /\ asked' = {}
    /\ opened' = [w \in Writers |-> NoSnap]
    /\ wpc' = [w \in Writers |-> IF wpc[w] = "waitReload" THEN AfterReload(w) ELSE wpc[w]]
    /\ ClientSocketCloses
    /\ UNCHANGED <<clock, disk, written, nextCid, lock, current, newest, drops>>

\* `lcb-search serve --snapshot <path>` opens the file at the path.
DaemonStarts ==
    /\ ~up
    /\ up' = TRUE
    /\ current' = disk
    /\ newest' = Max(newest, disk.gen)
    /\ UNCHANGED <<writerVars, asked, opened, stops, drops, clientVars>>

SocketCloses ==
    /\ up
    /\ drops < MaxDrops
    /\ drops' = drops + 1
    /\ ClientSocketCloses
    /\ UNCHANGED <<writerVars, up, current, asked, opened, newest, stops>>

-----------------------------------------------------------------------------
(* The Node client: engine.ts search() -> throughDaemon ->                 *)
(* searchWithDaemon -> SearchDaemon.withTables -> Query.run.               *)

SearchStarts(s) ==
    /\ pc[s] = "idle"
    /\ pc' = [pc EXCEPT ![s] = "needTables"]
    /\ attempt' = [attempt EXCEPT ![s] = 1]
    /\ floor' = [floor EXCEPT ![s] = newest]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, reading, tables, step, reply, used>>

\* this.tables ??= this.startReadTables(). The meta call reads gen and the
\* tables from one load of State.current (control() in serve/clients.rs).
\* With the daemon down the connect fails, the promise rejects, and its
\* catch clears this.tables.
ReadsTables(s) ==
    /\ pc[s] = "needTables"
    /\ pc' = [pc EXCEPT ![s] = "waitTables"]
    /\ IF slot # 0
       THEN /\ reading' = [reading EXCEPT ![s] = slot]
            /\ UNCHANGED <<slot, promise, metaReads>>
       ELSE /\ metaReads < MaxMetaReads
            /\ LET id == metaReads + 1 IN
               /\ metaReads' = id
               /\ reading' = [reading EXCEPT ![s] = id]
               /\ IF up
                  THEN /\ promise' = [promise EXCEPT ![id] =
                                        [st |-> "pending", gen |-> current.gen, cid |-> current.cid]]
                       /\ slot' = id
                  ELSE /\ promise' = [promise EXCEPT ![id] = [st |-> "failed", gen |-> 0, cid |-> 0]]
                       /\ slot' = 0
    /\ UNCHANGED <<writerVars, daemonVars, attempt, tables, step, reply, used, floor>>

TablesArrive(i) ==
    /\ promise[i].st = "pending"
    /\ promise' = [promise EXCEPT ![i].st = "ok"]
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads, pc, attempt, reading, tables, step, reply, used, floor>>

\* A fresh Query compiles the search against these tables.
GetsTables(s) ==
    /\ pc[s] = "waitTables"
    /\ promise[reading[s]].st = "ok"
    /\ tables' = [tables EXCEPT ![s] = [gen |-> promise[reading[s]].gen, cid |-> promise[reading[s]].cid]]
    /\ pc' = [pc EXCEPT ![s] = "compiled"]
    /\ step' = [step EXCEPT ![s] = 0]
    /\ used' = [used EXCEPT ![s] = {}]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, reply, floor>>

TablesFail(s) ==
    /\ pc[s] = "waitTables"
    /\ promise[reading[s]].st = "failed"
    /\ pc' = [pc EXCEPT ![s] = "postgres"]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, tables, step, reply, used, floor>>

\* One call. work() loads State.current once, checks gen against it, and
\* answers from it (serve/handle.rs). With the daemon down the connect
\* fails and throughDaemon falls back to Postgres.
SendsCall(s) ==
    /\ pc[s] = "compiled"
    /\ step[s] < CallsPerSearch
    /\ IF ~up
       THEN /\ pc' = [pc EXCEPT ![s] = "postgres"]
            /\ UNCHANGED reply
       ELSE LET stale == DaemonChecksGen /\ CarriesGen(step[s] + 1) /\ tables[s].gen # current.gen
            IN /\ reply' = [reply EXCEPT ![s] =
                              IF stale THEN [kind |-> "stale", gen |-> current.gen, cid |-> 0]
                                       ELSE [kind |-> "ok", gen |-> current.gen, cid |-> current.cid]]
               /\ pc' = [pc EXCEPT ![s] = "waitReply"]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, tables, step, used, floor>>

GetsOkReply(s) ==
    /\ pc[s] = "waitReply"
    /\ reply[s].kind = "ok"
    /\ used' = [used EXCEPT ![s] = @ \cup {reply[s].cid}]
    /\ step' = [step EXCEPT ![s] = @ + 1]
    /\ pc' = [pc EXCEPT ![s] = IF step[s] + 1 = CallsPerSearch THEN "answered" ELSE "compiled"]
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, tables, floor>>

\* StaleGeneration: if (this.tables === reading) this.tables = undefined,
\* then try again, or throw after MostAttempts so Postgres answers.
GetsStaleReply(s) ==
    /\ pc[s] = "waitReply"
    /\ reply[s].kind = "stale"
    /\ slot' = IF slot = reading[s] THEN 0 ELSE slot
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ IF attempt[s] = MostAttempts
       THEN /\ pc' = [pc EXCEPT ![s] = "postgres"]
            /\ UNCHANGED <<attempt, tables>>
       ELSE /\ pc' = [pc EXCEPT ![s] = "needTables"]
            /\ attempt' = [attempt EXCEPT ![s] = @ + 1]
            /\ tables' = [tables EXCEPT ![s] = NoSnap]
    /\ UNCHANGED <<writerVars, daemonVars, promise, metaReads, reading, step, used, floor>>

\* The daemon answers "busy", or a wait (within, DaemonConnection.call)
\* runs out first. send throws a plain Error, so Postgres answers.
FallsBack(s) ==
    /\ pc[s] \in {"waitTables", "waitReply"}
    /\ pc' = [pc EXCEPT ![s] = "postgres"]
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, tables, step, used, floor>>

\* The search's own deadline passes: DeadlineExceeded becomes a timed-out
\* refusal with no cards.
TimesOut(s) ==
    /\ pc[s] \in {"needTables", "waitTables", "compiled", "waitReply"}
    /\ pc' = [pc EXCEPT ![s] = "timedOut"]
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, attempt, reading, tables, step, used, floor>>

\* Nothing left to do. Keeps TLC from calling the end a deadlock.
Finished ==
    /\ \A s \in Searches : pc[s] \in Ended
    /\ \A w \in Writers : wpc[w] = "done"
    /\ UNCHANGED vars

-----------------------------------------------------------------------------

Next ==
    \/ ClockTicks \/ ClockStepsBack
    \/ \E w \in Writers : TakesLock(w) \/ WritesSnapshot(w) \/ ReleasesLock(w) \/ AsksReload(w)
    \/ \E w \in Writers : ReloadOpens(w) \/ ReloadStores(w)
    \/ DaemonStops \/ DaemonStarts \/ SocketCloses
    \/ \E s \in Searches :
          \/ SearchStarts(s) \/ ReadsTables(s) \/ GetsTables(s) \/ TablesFail(s)
          \/ SendsCall(s) \/ GetsOkReply(s) \/ GetsStaleReply(s) \/ FallsBack(s) \/ TimesOut(s)
    \/ \E i \in 1..MaxMetaReads : TablesArrive(i)
    \/ Finished

Spec == Init /\ [][Next]_vars

\* The searches behave alike, so TLC checks one order of them.
SearchSymmetry == Permutations(Searches)

-----------------------------------------------------------------------------
(* The properties.                                                          *)

\* A search the daemon answered used replies from the one snapshot whose
\* tables it compiled against. A mix maps shop and rule numbers from one
\* snapshot onto another's data.
OneSnapshotPerAnswer ==
    \A s \in Searches : pc[s] = "answered" => used[s] = {tables[s].cid}

\* A search the daemon answered is never older than a snapshot the daemon
\* had already served when the search began.
NoOlderThanServed ==
    \A s \in Searches : pc[s] = "answered" => tables[s].gen >= floor[s]

\* Two snapshots with one generation hold the same data. The gen check
\* means nothing without it.
GenerationNamesOneSnapshot ==
    \A a, b \in written : a.gen = b.gen => a.cid = b.cid

=============================================================================
