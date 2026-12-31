--------------------------- MODULE SearchSnapshots ---------------------------
(***************************************************************************)
(* The daemon in apps/api/searchd/, the two snapshot writers and the Node  *)
(* client in apps/api/src/db/search/ that compiles a search against one   *)
(* snapshot's tables. code-facts.tsv names the line of code behind each   *)
(* part of this model that a code change can make untrue.                  *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Searches,      \* searches one Node process runs on one SearchDaemon
    Builds,        \* runs of `lcb-search build` (npm run searchd:snapshot)
    StockUpdates,  \* runs of `lcb-search update-stock` (--stock-only)
    MaxClock,      \* the wall clock (format::now_ms) reads 1..MaxClock
    MaxStops,      \* times the daemon process stops
    MaxDrops,      \* times the client's socket closes while the daemon runs
    MaxMetaReads,  \* times the client asks the daemon for its tables
    Paths,         \* snapshot files. "a" is the one `serve --snapshot` opens.
    AllowLoss,     \* files can go missing or unreadable, and minting can fail
    AllowOwner     \* the owner can ask for a reload of any path, at any time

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

Fresh(n) == <<"random", n>>
MutantGen(n) == <<"mutant", n>>
NoGen == <<"none", 0>>
SeedIds == 2

Writers == ({"build"} \X (1..Builds)) \cup ({"stock"} \X (1..StockUpdates))
Kind(w) == w[1]

\* Generation::mint() (format.rs): 32 bytes from getrandom::fill. Two draws
\* match with a chance of 1 in 2^256, so the model gives every write its
\* own name.
Mint(w) == Fresh(SeedIds + IF Kind(w) = "build" THEN w[2] ELSE Builds + w[2])

BuildGeneration(w, now, header, prior) == Mint(w)
StockGeneration(w, priorGen) == Mint(w)

-----------------------------------------------------------------------------

Max(a, b) == IF a >= b THEN a ELSE b

NoSnap == [path |-> "none", cid |-> 0, gen |-> NoGen]
NoReply == [kind |-> "none", path |-> "none", cid |-> 0]
StaleReply == [kind |-> "stale", path |-> "none", cid |-> 0]
NoWriter == <<"none", 0>>

DirectReload == <<"owner", 0>>
Reloaders == IF AllowOwner THEN Writers \cup {DirectReload} ELSE Writers

Seed(p, start) ==
    CASE start = "missing" -> NoSnap
      [] p = "a" \/ start = "copy" -> [path |-> p, cid |-> 1, gen |-> Fresh(1)]
      [] OTHER -> [path |-> p, cid |-> 2, gen |-> Fresh(2)]

\* "postgres" means throughDaemon returned undefined, so Postgres answered
\* the whole search.
Ended == {"answered", "postgres", "timedOut"}

VARIABLES
    disk,
    header,
    written,    \* every snapshot ever written: history for the invariants
    nextCid,
    lock,
    target,
    wpc,
    up,         \* the daemon process runs
    current,    \* the snapshot it serves (State.current)
    asked,      \* writers whose reload request waits for state.reloading
    opened,
    newestServed,
    stops,
    drops,
    slot,       \* SearchDaemon.tables: 0, or the id of the cached promise
    promise,    \* each tables promise: its state and the snapshot it read
    metaReads,
    pc,
    attempt,    \* withTables' attempt
    reading,    \* the promise id the search awaits or got its tables from
    tables,     \* the snapshot whose tables the search compiled against
    step,       \* how many calls of this attempt got an ok reply
    reply,
    used,
    floor       \* newestServed when the search began

writerVars == <<disk, header, written, nextCid, lock, target, wpc>>
daemonVars == <<up, current, asked, opened, newestServed, stops, drops>>
clientVars == <<slot, promise, metaReads, pc, attempt, reading, tables, step, reply, used, floor>>
vars == <<writerVars, daemonVars, clientVars>>

Snapshots == written \cup {NoSnap}
Cids == 0..(SeedIds + Builds + StockUpdates)

TypeOK ==
    /\ disk \in [Paths -> Snapshots]
    /\ header \in [Paths -> {"good", "missing", "unreadable"}]
    /\ lock \in [Paths -> Writers \cup {NoWriter}]
    /\ target \in [Writers -> Paths \cup {"none"}]
    /\ wpc \in [Writers -> {"idle", "locked", "written", "unlocked", "waitReload", "reloaded", "done"}]
    /\ up \in BOOLEAN
    /\ current \in Snapshots
    /\ up => current \in written
    /\ asked \subseteq Writers
    /\ opened \in [Reloaders -> Snapshots]
    /\ newestServed \in [Paths -> Cids]
    /\ slot \in 0..MaxMetaReads
    /\ metaReads \in 0..MaxMetaReads
    /\ pc \in [Searches -> {"idle", "needTables", "waitTables", "compiled", "waitReply"} \cup Ended]
    /\ attempt \in [Searches -> 1..MostAttempts]
    /\ tables \in [Searches -> Snapshots]
    /\ step \in [Searches -> 0..CallsPerSearch]
    /\ floor \in [Searches -> [Paths -> Cids]]

Init ==
    /\ \E start \in [Paths -> {"own", "copy", "missing"}] :
          /\ Searches # {} => start["a"] # "missing"
          /\ disk = [p \in Paths |-> Seed(p, start[p])]
    /\ header = [p \in Paths |-> IF disk[p] = NoSnap THEN "missing" ELSE "good"]
    /\ written = {disk[p] : p \in Paths} \ {NoSnap}
    /\ nextCid = SeedIds + 1
    /\ lock = [p \in Paths |-> NoWriter]
    /\ target = [w \in Writers |-> "none"]
    /\ wpc = [w \in Writers |-> "idle"]
    /\ up = (disk["a"] # NoSnap)
    /\ current = disk["a"]
    /\ asked = {}
    /\ opened = [r \in Reloaders |-> NoSnap]
    /\ newestServed = [p \in Paths |-> IF p = "a" THEN disk[p].cid ELSE 0]
    /\ stops = 0
    /\ drops = 0
    /\ slot = 0
    /\ promise = [i \in 1..MaxMetaReads |-> [st |-> "unused", snap |-> NoSnap]]
    /\ metaReads = 0
    /\ pc = [s \in Searches |-> "idle"]
    /\ attempt = [s \in Searches |-> 1]
    /\ reading = [s \in Searches |-> 0]
    /\ tables = [s \in Searches |-> NoSnap]
    /\ step = [s \in Searches |-> 0]
    /\ reply = [s \in Searches |-> NoReply]
    /\ used = [s \in Searches |-> {}]
    /\ floor = [s \in Searches |-> [p \in Paths |-> 0]]

-----------------------------------------------------------------------------
(* The files. The daemon's mapping of the old file stays as it was.       *)

FileBecomesUnavailable(p, h) ==
    /\ AllowLoss
    /\ header[p] = "good"
    /\ header' = [header EXCEPT ![p] = h]
    /\ UNCHANGED <<disk, written, nextCid, lock, target, wpc, daemonVars, clientVars>>

InstallsCandidate ==
    /\ AllowOwner
    /\ "b" \in Paths
    /\ header["b"] = "good"
    /\ disk["b"].cid > SeedIds
    /\ newestServed["b"] = disk["b"].cid
    /\ lock["a"] = NoWriter
    /\ disk["a"].cid < disk["b"].cid
    /\ LET installed == [disk["b"] EXCEPT !.path = "a"]
       IN /\ disk' = [disk EXCEPT !["a"] = installed, !["b"] = NoSnap]
          /\ written' = written \cup {installed}
    /\ header' = [header EXCEPT !["a"] = "good", !["b"] = "missing"]
    /\ UNCHANGED <<nextCid, lock, target, wpc, daemonVars, clientVars>>

HeaderReadableAgain(p) ==
    /\ AllowLoss
    /\ header[p] = "unreadable"
    /\ header' = [header EXCEPT ![p] = "good"]
    /\ UNCHANGED <<disk, written, nextCid, lock, target, wpc, daemonVars, clientVars>>

-----------------------------------------------------------------------------
(* Writers. build: lock, write, unlock, then main.rs asks for a reload.    *)
(* update-stock: lock, write, ask for a reload, then unlock.               *)

\* Canonicalize dead per-search, per-writer, and promise fields once they can never be
\* read again by any action or invariant. Doing this inside transitions (instead of a VIEW)
\* keeps TLC's fast native state fingerprinting with zero per-state VIEW overhead.
ZeroFloor == [p \in Paths |-> 0]
UnusedPromise == [st |-> "unused", snap |-> NoSnap]
CleanPromises(sl, pr, pcs, rds) ==
    [i \in 1..MaxMetaReads |->
        IF pr[i].st \in {"ok", "failed"} /\ sl # i
           /\ \A s \in Searches : pcs[s] = "waitTables" => rds[s] # i
        THEN UnusedPromise ELSE pr[i]]
DropSearch(s, endPc) ==
    /\ pc' = [pc EXCEPT ![s] = endPc]
    /\ attempt' = [attempt EXCEPT ![s] = 1]
    /\ reading' = [reading EXCEPT ![s] = 0]
    /\ tables' = [tables EXCEPT ![s] = NoSnap]
    /\ step' = [step EXCEPT ![s] = 0]
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ used' = [used EXCEPT ![s] = {}]
    /\ floor' = [floor EXCEPT ![s] = ZeroFloor]

AfterReload(w) == IF Kind(w) = "build" THEN "done" ELSE "reloaded"
CanWrite(w, p) == Kind(w) = "build" \/ header[p] = "good"

TakesLock(w, p) ==
    /\ wpc[w] = "idle"
    /\ lock[p] = NoWriter
    /\ lock' = [lock EXCEPT ![p] = w]
    /\ target' = [target EXCEPT ![w] = p]
    /\ wpc' = [wpc EXCEPT ![w] = "locked"]
    /\ UNCHANGED <<disk, header, written, nextCid, daemonVars, clientVars>>

WritesSnapshot(w) ==
    /\ wpc[w] = "locked"
    /\ LET p == target[w]
           prior == Cardinality({x \in written : x.path = p})
       IN /\ CanWrite(w, p)
          /\ \E now \in 1..MaxClock :
                LET gen == IF Kind(w) = "build"
                           THEN BuildGeneration(w, now, header[p], prior)
                           ELSE StockGeneration(w, disk[p].gen)
                    new == [path |-> p, cid |-> nextCid, gen |-> gen]
                IN /\ disk' = [disk EXCEPT ![p] = new]
                   /\ written' = written \cup {new}
          /\ header' = [header EXCEPT ![p] = "good"]
    /\ nextCid' = nextCid + 1
    /\ wpc' = [wpc EXCEPT ![w] = "written"]
    /\ UNCHANGED <<lock, target, daemonVars, clientVars>>

StockReadFails(w) ==
    /\ Kind(w) = "stock"
    /\ wpc[w] = "locked"
    /\ header[target[w]] # "good"
    /\ lock' = [lock EXCEPT ![target[w]] = NoWriter]
    /\ target' = [target EXCEPT ![w] = "none"]
    /\ wpc' = [wpc EXCEPT ![w] = "done"]
    /\ UNCHANGED <<disk, header, written, nextCid, daemonVars, clientVars>>

MintFails(w) ==
    /\ AllowLoss
    /\ wpc[w] = "locked"
    /\ CanWrite(w, target[w])
    /\ lock' = [lock EXCEPT ![target[w]] = NoWriter]
    /\ target' = [target EXCEPT ![w] = "none"]
    /\ wpc' = [wpc EXCEPT ![w] = "done"]
    /\ UNCHANGED <<disk, header, written, nextCid, daemonVars, clientVars>>

ReleasesLock(w) ==
    /\ \/ Kind(w) = "build" /\ wpc[w] = "written"
       \/ Kind(w) = "stock" /\ wpc[w] = "reloaded"
    /\ lock' = [lock EXCEPT ![target[w]] = NoWriter]
    /\ wpc' = [wpc EXCEPT ![w] = IF Kind(w) = "build" THEN "unlocked" ELSE "done"]
    /\ target' = IF Kind(w) = "stock" THEN [target EXCEPT ![w] = "none"] ELSE target
    /\ UNCHANGED <<disk, header, written, nextCid, daemonVars, clientVars>>

ReadyToReload(w) ==
    \/ Kind(w) = "build" /\ wpc[w] = "unlocked"
    \/ Kind(w) = "stock" /\ wpc[w] = "written"

AsksReload(w) ==
    /\ ReadyToReload(w)
    /\ up
    /\ asked' = asked \cup {w}
    /\ wpc' = [wpc EXCEPT ![w] = "waitReload"]
    /\ UNCHANGED <<disk, header, written, nextCid, lock, target>>
    /\ UNCHANGED <<up, current, opened, newestServed, stops, drops, clientVars>>

ReloadNotSent(w) ==
    /\ ReadyToReload(w)
    /\ wpc' = [wpc EXCEPT ![w] = AfterReload(w)]
    /\ target' = IF AfterReload(w) = "done" THEN [target EXCEPT ![w] = "none"] ELSE target
    /\ UNCHANGED <<disk, header, written, nextCid, lock, daemonVars, clientVars>>

-----------------------------------------------------------------------------
NoReloadOpen == \A r \in Reloaders : opened[r] = NoSnap

ReloadOpens(r, p) ==
    /\ up
    /\ opened[r] = NoSnap
    /\ ReloadsOneAtATime => NoReloadOpen
    /\ IF r = DirectReload THEN TRUE ELSE r \in asked /\ target[r] = p
    /\ header[p] = "good"
    /\ opened' = [opened EXCEPT ![r] = disk[p]]
    /\ asked' = asked \ {r}
    /\ UNCHANGED <<writerVars, up, current, newestServed, stops, drops, clientVars>>

ReloadFails(w) ==
    /\ up
    /\ w \in asked
    /\ ReloadsOneAtATime => NoReloadOpen
    /\ header[target[w]] # "good"
    /\ asked' = asked \ {w}
    /\ wpc' = [wpc EXCEPT ![w] = AfterReload(w)]
    /\ target' = IF AfterReload(w) = "done" THEN [target EXCEPT ![w] = "none"] ELSE target
    /\ UNCHANGED <<disk, header, written, nextCid, lock>>
    /\ UNCHANGED <<up, current, opened, newestServed, stops, drops, clientVars>>

ReloadStores(r) ==
    /\ up
    /\ opened[r] # NoSnap
    /\ current' = opened[r]
    /\ newestServed' = [newestServed EXCEPT ![opened[r].path] = Max(@, opened[r].cid)]
    /\ opened' = [opened EXCEPT ![r] = NoSnap]
    /\ wpc' = IF r = DirectReload THEN wpc ELSE [wpc EXCEPT ![r] = AfterReload(r)]
    /\ target' = IF r = DirectReload \/ AfterReload(r) # "done" THEN target ELSE [target EXCEPT ![r] = "none"]
    /\ UNCHANGED <<disk, header, written, nextCid, lock>>
    /\ UNCHANGED <<up, asked, stops, drops, clientVars>>

\* DaemonConnection.end: every waiting call fails, and onClose clears
\* SearchDaemon.tables.
ClientSocketCloses ==
    /\ slot' = 0
    /\ pc' = [s \in Searches |-> IF pc[s] = "waitReply" THEN "postgres" ELSE pc[s]]
    /\ attempt' = [s \in Searches |-> IF pc[s] = "waitReply" THEN 1 ELSE attempt[s]]
    /\ reading' = [s \in Searches |-> IF pc[s] = "waitReply" THEN 0 ELSE reading[s]]
    /\ tables' = [s \in Searches |-> IF pc[s] = "waitReply" THEN NoSnap ELSE tables[s]]
    /\ step' = [s \in Searches |-> IF pc[s] = "waitReply" THEN 0 ELSE step[s]]
    /\ reply' = [s \in Searches |-> NoReply]
    /\ used' = [s \in Searches |-> IF pc[s] = "waitReply" THEN {} ELSE used[s]]
    /\ floor' = [s \in Searches |-> IF pc[s] = "waitReply" THEN ZeroFloor ELSE floor[s]]
    /\ promise' = CleanPromises(0,
         [i \in 1..MaxMetaReads |->
           IF promise[i].st = "pending"
           THEN [promise[i] EXCEPT !.st = "failed"]
           ELSE promise[i]],
         pc', reading')
    /\ UNCHANGED metaReads

DaemonStops ==
    /\ up
    /\ stops < MaxStops
    /\ up' = FALSE
    /\ stops' = stops + 1
    /\ asked' = {}
    /\ opened' = [r \in Reloaders |-> NoSnap]
    /\ wpc' = [w \in Writers |-> IF wpc[w] = "waitReload" THEN AfterReload(w) ELSE wpc[w]]
    /\ target' = [w \in Writers |-> IF wpc[w] = "waitReload" /\ AfterReload(w) = "done" THEN "none" ELSE target[w]]
    /\ ClientSocketCloses
    /\ UNCHANGED <<disk, header, written, nextCid, lock, current, newestServed, drops>>

DaemonStarts(p) ==
    /\ ~up
    /\ header[p] = "good"
    /\ up' = TRUE
    /\ current' = disk[p]
    /\ newestServed' = [newestServed EXCEPT ![p] = Max(@, disk[p].cid)]
    /\ UNCHANGED <<writerVars, asked, opened, stops, drops, clientVars>>

SocketCloses ==
    /\ up
    /\ drops < MaxDrops
    /\ drops' = drops + 1
    /\ ClientSocketCloses
    /\ UNCHANGED <<writerVars, up, current, asked, opened, newestServed, stops>>

-----------------------------------------------------------------------------

SearchStarts(s) ==
    /\ pc[s] = "idle"
    /\ pc' = [pc EXCEPT ![s] = "needTables"]
    /\ attempt' = [attempt EXCEPT ![s] = 1]
    /\ floor' = [floor EXCEPT ![s] = newestServed]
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
                  THEN /\ promise' = [promise EXCEPT ![id] = [st |-> "pending", snap |-> current]]
                       /\ slot' = id
                  ELSE /\ promise' = [promise EXCEPT ![id] = [st |-> "failed", snap |-> NoSnap]]
                       /\ slot' = 0
    /\ UNCHANGED <<writerVars, daemonVars, attempt, tables, step, reply, used, floor>>

TablesArrive(i) ==
    /\ promise[i].st = "pending"
    /\ promise' = CleanPromises(slot, [promise EXCEPT ![i].st = "ok"], pc, reading)
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads, pc, attempt, reading, tables, step, reply, used, floor>>

\* A fresh Query compiles the search against these tables.
GetsTables(s) ==
    /\ pc[s] = "waitTables"
    /\ promise[reading[s]].st = "ok"
    /\ tables' = [tables EXCEPT ![s] = promise[reading[s]].snap]
    /\ pc' = [pc EXCEPT ![s] = "compiled"]
    /\ step' = [step EXCEPT ![s] = 0]
    /\ used' = [used EXCEPT ![s] = {}]
    /\ promise' = CleanPromises(slot, promise, pc', reading)
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads, attempt, reading, reply, floor>>

TablesFail(s) ==
    /\ pc[s] = "waitTables"
    /\ promise[reading[s]].st = "failed"
    /\ DropSearch(s, "postgres")
    /\ promise' = CleanPromises(slot, promise, pc', reading')
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads>>

\* One call. work() loads State.current once, checks gen against it, and
\* answers from it (serve/handle.rs). With the daemon down the connect
\* fails and throughDaemon falls back to Postgres.
SendsCall(s) ==
    /\ pc[s] = "compiled"
    /\ step[s] < CallsPerSearch
    /\ IF ~up
       THEN /\ DropSearch(s, "postgres")
            /\ UNCHANGED <<slot, promise, metaReads>>
       ELSE LET stale == DaemonChecksGen /\ CarriesGen(step[s] + 1) /\ tables[s].gen # current.gen
            IN /\ reply' = [reply EXCEPT ![s] =
                              IF stale THEN StaleReply
                                       ELSE [kind |-> "ok", path |-> current.path, cid |-> current.cid]]
               /\ pc' = [pc EXCEPT ![s] = "waitReply"]
               /\ UNCHANGED <<slot, promise, metaReads, attempt, reading, tables, step, used, floor>>
    /\ UNCHANGED <<writerVars, daemonVars>>

GetsOkReply(s) ==
    /\ pc[s] = "waitReply"
    /\ reply[s].kind = "ok"
    /\ used' = [used EXCEPT ![s] = @ \cup {[path |-> reply[s].path, cid |-> reply[s].cid]}]
    /\ LET done == step[s] + 1 = CallsPerSearch IN
       /\ step' = [step EXCEPT ![s] = IF done THEN 0 ELSE @ + 1]
       /\ pc' = [pc EXCEPT ![s] = IF done THEN "answered" ELSE "compiled"]
       /\ attempt' = IF done THEN [attempt EXCEPT ![s] = 1] ELSE attempt
       /\ reading' = IF done THEN [reading EXCEPT ![s] = 0] ELSE reading
    /\ reply' = [reply EXCEPT ![s] = NoReply]
    /\ UNCHANGED <<writerVars, daemonVars, slot, promise, metaReads, tables, floor>>

\* StaleGeneration: if (this.tables === reading) this.tables = undefined,
\* then try again, or throw after MostAttempts so Postgres answers.
RejectsGeneration(s) ==
    /\ \/ /\ pc[s] = "waitReply"
          /\ reply[s].kind = "stale"
       \/ /\ pc[s] = "waitTables"
          /\ promise[reading[s]].st = "ok"
    /\ slot' = IF slot = reading[s] THEN 0 ELSE slot
    /\ IF attempt[s] = MostAttempts
       THEN DropSearch(s, "postgres")
       ELSE /\ pc' = [pc EXCEPT ![s] = "needTables"]
            /\ attempt' = [attempt EXCEPT ![s] = @ + 1]
            /\ reading' = [reading EXCEPT ![s] = 0]
            /\ tables' = [tables EXCEPT ![s] = NoSnap]
            /\ step' = [step EXCEPT ![s] = 0]
            /\ reply' = [reply EXCEPT ![s] = NoReply]
            /\ used' = [used EXCEPT ![s] = {}]
            /\ UNCHANGED floor
    /\ promise' = CleanPromises(slot', promise, pc', reading')
    /\ UNCHANGED <<writerVars, daemonVars, metaReads>>

\* The daemon answers "busy", or a wait (within, DaemonConnection.call)
\* runs out first. send throws a plain Error, so Postgres answers.
FallsBack(s) ==
    /\ pc[s] \in {"waitTables", "waitReply"}
    /\ DropSearch(s, "postgres")
    /\ promise' = CleanPromises(slot, promise, pc', reading')
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads>>

\* The search's own deadline passes: DeadlineExceeded becomes a timed-out
\* refusal with no cards.
TimesOut(s) ==
    /\ pc[s] \in {"needTables", "waitTables", "compiled", "waitReply"}
    /\ DropSearch(s, "timedOut")
    /\ promise' = CleanPromises(slot, promise, pc', reading')
    /\ UNCHANGED <<writerVars, daemonVars, slot, metaReads>>

\* Keeps TLC from calling the end a deadlock.
Finished ==
    /\ \A s \in Searches : pc[s] \in Ended
    /\ \A w \in Writers : wpc[w] = "done"
    /\ UNCHANGED vars

-----------------------------------------------------------------------------

Next ==
    \/ InstallsCandidate
    \/ \E p \in Paths, h \in {"missing", "unreadable"} : FileBecomesUnavailable(p, h)
    \/ \E p \in Paths : HeaderReadableAgain(p)
    \/ \E w \in Writers :
          \/ \E p \in Paths : TakesLock(w, p)
          \/ WritesSnapshot(w) \/ StockReadFails(w) \/ MintFails(w)
          \/ ReleasesLock(w) \/ AsksReload(w) \/ ReloadNotSent(w) \/ ReloadFails(w)
    \/ \E r \in Reloaders : (\E p \in Paths : ReloadOpens(r, p)) \/ ReloadStores(r)
    \/ DaemonStops \/ (\E p \in Paths : DaemonStarts(p)) \/ SocketCloses
    \/ \E s \in Searches :
          \/ SearchStarts(s) \/ ReadsTables(s) \/ GetsTables(s) \/ TablesFail(s)
          \/ SendsCall(s) \/ GetsOkReply(s) \/ RejectsGeneration(s) \/ FallsBack(s) \/ TimesOut(s)
    \/ \E i \in 1..MaxMetaReads : TablesArrive(i)
    \/ Finished

Spec == Init /\ [][Next]_vars

\* The searches behave alike, so TLC checks one order of them.
SearchSymmetry == Permutations(Searches)

-----------------------------------------------------------------------------
\* A search the daemon answered used replies from the one snapshot whose
\* tables it compiled against.
OneSnapshotPerAnswer ==
    \A s \in Searches : pc[s] = "answered" => {r.cid : r \in used[s]} = {tables[s].cid}

\* Each reply a search the daemon answered used is no older than the newest
\* snapshot the daemon had served from that reply's path when the search
\* began. Order exists only within one path: the order of its writes.
NoOlderThanServed ==
    \A s \in Searches : pc[s] = "answered" => \A r \in used[s] : r.cid >= floor[s][r.path]

\* Two snapshots with one generation hold the same data, at any path.
GenerationNamesOneSnapshot ==
    \A a, b \in written : a.gen = b.gen => a.cid = b.cid

=============================================================================
