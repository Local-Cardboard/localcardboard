---------------------------- MODULE SnapshotFile ----------------------------
(***************************************************************************)
(* The file a snapshot's name holds while builds and stock updates replace *)
(* it, are killed or lose power: `lock` and `write_atomically` in          *)
(* apps/api/searchd/src/format.rs, `build` in builder/mod.rs and `update`  *)
(* in stock_update.rs.                                                     *)
(*                                                                         *)
(* Claims, at every point one of them can be cut off:                      *)
(* - AlwaysWhole: the name holds a whole snapshot, also after a power cut. *)
(* - NeverOlder: no writer replaces a snapshot with older cards or stock.  *)
(* - OkLasts: a writer that returned Ok leaves its cards and stock, or     *)
(*   newer ones, there for good.                                           *)
(*                                                                         *)
(* Bounds: Builds and Updates writers, each run once, Commits commits to   *)
(* the database and any number of power cuts. Assumes what POSIX and Linux *)
(* file systems promise: `rename` swaps the name at once, a synced file    *)
(* keeps its bytes and a synced folder its names. Until then a power cut   *)
(* may lose either.                                                        *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Builds, Updates, Commits

Writers == 1..(Builds + Updates)
IsUpdate(w) == w > Builds

\* The snapshot there at first. Each writer's file goes by the writer's number.
First == 0
Files == {First} \cup Writers
Nobody == 0

VARIABLES
    db,       \* commits so far
    holder,   \* who holds the lock beside the name
    at,       \* where each writer is
    base,     \* the file each update copies its card part from
    cards, stock,  \* the commit each file's card and stock parts were read at
    whole,    \* files with all their bytes, the header last
    synced,   \* files a power cut can't harm
    name,     \* the file the name holds
    onDisk,   \* the files it may hold after a power cut
    older     \* a writer replaced a file with an older one

vars == <<db, holder, at, base, cards, stock, whole, synced, name, onDisk, older>>

Init ==
    /\ db = 1 /\ holder = Nobody
    /\ at = [w \in Writers |-> "started"] /\ base = [w \in Writers |-> First]
    /\ cards = [f \in Files |-> 0] /\ stock = [f \in Files |-> 0]
    /\ whole = {First} /\ synced = {First} /\ name = First /\ onDisk = {First}
    /\ older = FALSE

Go(w, place) == at' = [at EXCEPT ![w] = place]

Commit ==
    /\ db < Commits
    /\ db' = db + 1
    /\ UNCHANGED <<holder, at, base, cards, stock, whole, synced, name, onDisk, older>>

Lock(w) ==
    /\ at[w] = "started" /\ holder = Nobody
    /\ holder' = w
    /\ base' = [base EXCEPT ![w] = name]
    /\ Go(w, "locked")
    /\ UNCHANGED <<db, cards, stock, whole, synced, name, onDisk, older>>

ReadTables(w) ==
    /\ at[w] = "locked"
    /\ stock' = [stock EXCEPT ![w] = db]
    /\ cards' = [cards EXCEPT ![w] = IF IsUpdate(w) THEN cards[base[w]] ELSE db]
    /\ Go(w, "read")
    /\ UNCHANGED <<db, holder, base, whole, synced, name, onDisk, older>>

\* A new file beside the name, its header last
Write(w) ==
    /\ at[w] = "read"
    /\ whole' = whole \cup {w}
    /\ Go(w, "written")
    /\ UNCHANGED <<db, holder, base, cards, stock, synced, name, onDisk, older>>

SyncFile(w) ==
    /\ at[w] = "written"
    /\ synced' = synced \cup {w}
    /\ Go(w, "synced")
    /\ UNCHANGED <<db, holder, base, cards, stock, whole, name, onDisk, older>>

Rename(w) ==
    /\ at[w] = "synced"
    /\ name' = w /\ onDisk' = onDisk \cup {w}
    /\ older' = (older \/ cards[w] < cards[name] \/ stock[w] < stock[name])
    /\ Go(w, "renamed")
    /\ UNCHANGED <<db, holder, base, cards, stock, whole, synced>>

SyncFolder(w) ==
    /\ at[w] = "renamed"
    /\ onDisk' = {name}
    /\ Go(w, "ok") /\ holder' = Nobody
    /\ UNCHANGED <<db, base, cards, stock, whole, synced, name, older>>

Active(w) == at[w] \notin {"started", "ok", "failed"}

\* An error or a kill. The lock goes with the process.
Fail(w) ==
    /\ Active(w)
    /\ Go(w, "failed")
    /\ holder' = IF holder = w THEN Nobody ELSE holder
    /\ UNCHANGED <<db, base, cards, stock, whole, synced, name, onDisk, older>>

PowerCut ==
    /\ at' = [w \in Writers |-> IF Active(w) THEN "failed" ELSE at[w]]
    /\ holder' = Nobody
    /\ name' \in onDisk /\ onDisk' = {name'}
    /\ \E lost \in SUBSET (whole \ synced) : whole' = whole \ lost
    /\ UNCHANGED <<db, base, cards, stock, synced, older>>

Next ==
    \/ Commit \/ PowerCut
    \/ \E w \in Writers :
         Lock(w) \/ ReadTables(w) \/ Write(w) \/ SyncFile(w) \/ Rename(w) \/ SyncFolder(w)
         \/ Fail(w)

Spec == Init /\ [][Next]_vars

AlwaysWhole == name \in whole /\ onDisk \subseteq whole \cap synced

NeverOlder == ~older

OkLasts ==
    \A w \in Writers : at[w] = "ok" =>
      \A f \in onDisk \cup {name} : cards[f] >= cards[w] /\ stock[f] >= stock[w]

=============================================================================
