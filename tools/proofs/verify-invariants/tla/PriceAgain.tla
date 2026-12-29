----------------------------- MODULE PriceAgain -----------------------------
(* When a price import reads a build again: once a card import has added printings or
   finishes that no load of the build saw.

   Claims:
   - A run that skips the newest build loaded skips no added printing: some load of that
     build looked for the prices of every one committed when the run checked (NoneOwed).
   - Each card import that added something has a build read again at most once, whether or
     not the build has a price for what it added (OncePerImport). Failed reads aside: the
     next run tries again.
   - No run waits for ever (TLC's deadlock check).

   Bounds: three price runs, two card imports and two builds, listed in any order. Any card
   import may add nothing, any price run may be forced, and any run may fail at any step.

   Stands for isLoaded, newestSuccessWith and newestRunSeen (apps/api/src/db/import-run.ts),
   newestAddingRun (apps/api/src/db/scryfall.ts) and the price source's readAgain and save
   (apps/api/src/lib/mtgjson/import.ts). ImportRun.tla has the locks and lost connections they
   rely on. A load by a version that logged no cardRun is outside it, and counts as one that
   saw no card import. *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS PriceRuns, CardRuns, NoOne

VARIABLES
  lastId,   \* the last import_run ID given out. A save that fails loses its own.
  holder,   \* the run holding each source's lock
  pc,       \* where each run is
  id,       \* the ID of each run's row
  rows,     \* the runs whose row is committed, each with its data unless it failed
  status,   \* what each run's row says
  adds,     \* whether each card import adds a printing or a finish
  force,    \* whether each price run was given --force
  build,    \* the build each price run found
  again,    \* whether it read that build though another had loaded it
  cardRun,  \* the import_run ID it logs as the newest adding import it saw
  joined,   \* the adding imports whose printings its save looked for
  owed      \* the adding imports no load had looked for when it skipped the build

vars == <<lastId, holder, pc, id, rows, status, adds, force, build, again, cardRun,
          joined, owed>>

Runs == PriceRuns \cup CardRuns
Alike == Permutations(PriceRuns) \cup Permutations(CardRuns)
Source(r) == IF r \in PriceRuns THEN "prices" ELSE "cards"
Max(numbers) == CHOOSE most \in numbers \cup {0} : \A each \in numbers : each <= most

Saved(r) == r \in rows /\ status[r] = "succeeded"
Adding == {c \in CardRuns : Saved(c) /\ adds[c]}
Loads(b) == {p \in PriceRuns : Saved(p) /\ build[p] = b}
Newest == Max({build[p] : p \in {each \in PriceRuns : Saved(each)}})

(* The two queries, by name, so a mutant can change one. *)
CountsAsAdding(c) == Saved(c) /\ adds[c]
NewestAddingRun == Max({id[c] : c \in {each \in CardRuns : CountsAsAdding(each)}})
NewestRunSeen(b) == Max({cardRun[p] : p \in Loads(b)})
IsDue(b) == NewestAddingRun > NewestRunSeen(b)
ReadsRunFirst == TRUE

Init ==
  /\ lastId = 0
  /\ holder = [s \in {"prices", "cards"} |-> NoOne]
  /\ pc = [r \in Runs |-> "start"]
  /\ id = [r \in Runs |-> 0]
  /\ rows = {}
  /\ status = [r \in Runs |-> "none"]
  /\ adds = [c \in CardRuns |-> FALSE]
  /\ force = [p \in PriceRuns |-> FALSE]
  /\ build = [p \in PriceRuns |-> 0]
  /\ again = [p \in PriceRuns |-> FALSE]
  /\ cardRun = [p \in PriceRuns |-> 0]
  /\ joined = [p \in PriceRuns |-> {}]
  /\ owed = [p \in PriceRuns |-> {}]

TakeLock(r) ==
  /\ pc[r] = "start"
  /\ holder[Source(r)] = NoOne
  /\ holder' = [holder EXCEPT ![Source(r)] = r]
  /\ IF r \in PriceRuns
     THEN /\ pc' = [pc EXCEPT ![r] = "locked"]
          /\ \E b \in 1..2, forced \in BOOLEAN :
               build' = [build EXCEPT ![r] = b] /\ force' = [force EXCEPT ![r] = forced]
          /\ UNCHANGED adds
     ELSE /\ pc' = [pc EXCEPT ![r] = "saving"]
          /\ \E some \in BOOLEAN : adds' = [adds EXCEPT ![r] = some]
          /\ UNCHANGED <<build, force>>
  /\ UNCHANGED <<lastId, id, rows, status, again, cardRun, joined, owed>>

Check(p) ==
  /\ pc[p] = "locked"
  /\ LET sameBuild == build[p] = Newest
         loads == force[p] \/ build[p] > Newest \/ (sameBuild /\ IsDue(build[p]))
         seen == UNION {joined[q] : q \in Loads(build[p])}
     IN /\ pc' = [pc EXCEPT ![p] = IF loads THEN "reading" ELSE "logging"]
        /\ status' = [status EXCEPT ![p] = IF loads THEN "succeeded" ELSE "unchanged"]
        /\ again' = [again EXCEPT ![p] = loads /\ sameBuild /\ ~force[p]]
        /\ owed' = [owed EXCEPT ![p] = IF ~loads /\ sameBuild THEN Adding \ seen ELSE {}]
  /\ UNCHANGED <<lastId, holder, id, rows, adds, force, build, cardRun, joined>>

(* The save's two reads. Each statement sees what is committed when it starts. *)
ReadRun(p) ==
  /\ pc[p] = IF ReadsRunFirst THEN "reading" ELSE "looked"
  /\ cardRun' = [cardRun EXCEPT ![p] = NewestAddingRun]
  /\ pc' = [pc EXCEPT ![p] = IF ReadsRunFirst THEN "has run" ELSE "logging"]
  /\ UNCHANGED <<lastId, holder, id, rows, status, adds, force, build, again, joined, owed>>

LookForPrintings(p) ==
  /\ pc[p] = IF ReadsRunFirst THEN "has run" ELSE "reading"
  /\ joined' = [joined EXCEPT ![p] = Adding]
  /\ pc' = [pc EXCEPT ![p] = IF ReadsRunFirst THEN "logging" ELSE "looked"]
  /\ UNCHANGED <<lastId, holder, id, rows, status, adds, force, build, again, cardRun, owed>>

(* The row gets its ID in the save's transaction, and is seen once that commits. *)
Log(r) ==
  /\ pc[r] = IF r \in PriceRuns THEN "logging" ELSE "saving"
  /\ lastId' = lastId + 1
  /\ id' = [id EXCEPT ![r] = lastId + 1]
  /\ status' = IF r \in PriceRuns THEN status ELSE [status EXCEPT ![r] = "succeeded"]
  /\ pc' = [pc EXCEPT ![r] = "committing"]
  /\ UNCHANGED <<holder, rows, adds, force, build, again, cardRun, joined, owed>>

Commit(r) ==
  /\ pc[r] = "committing"
  /\ rows' = rows \cup {r}
  /\ holder' = [holder EXCEPT ![Source(r)] = NoOne]
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<lastId, id, status, adds, force, build, again, cardRun, joined, owed>>

(* A failure is logged on another session, without the lock, so another run can come first.
   What it found is forgotten here, only to keep the states few. *)
Fail(r) ==
  /\ pc[r] \notin {"start", "failed", "done"}
  /\ holder' = [holder EXCEPT ![Source(r)] = NoOne]
  /\ status' = [status EXCEPT ![r] = "failed"]
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ id' = [id EXCEPT ![r] = 0]
  /\ IF r \in PriceRuns
     THEN /\ force' = [force EXCEPT ![r] = FALSE]
          /\ build' = [build EXCEPT ![r] = 0]
          /\ again' = [again EXCEPT ![r] = FALSE]
          /\ cardRun' = [cardRun EXCEPT ![r] = 0]
          /\ joined' = [joined EXCEPT ![r] = {}]
          /\ owed' = [owed EXCEPT ![r] = {}]
     ELSE UNCHANGED <<force, build, again, cardRun, joined, owed>>
  /\ UNCHANGED <<lastId, rows, adds>>

LogFailure(r) ==
  /\ pc[r] = "failed"
  /\ lastId' = lastId + 1
  /\ id' = [id EXCEPT ![r] = lastId + 1]
  /\ rows' = rows \cup {r}
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<holder, status, adds, force, build, again, cardRun, joined, owed>>

Finished == (\A r \in Runs : pc[r] = "done") /\ UNCHANGED vars

Next ==
  \/ \E r \in Runs : TakeLock(r) \/ Log(r) \/ Commit(r) \/ Fail(r) \/ LogFailure(r)
  \/ \E p \in PriceRuns : Check(p) \/ ReadRun(p) \/ LookForPrintings(p)
  \/ Finished
Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
NoneOwed == \A p \in PriceRuns : owed[p] = {}

OncePerImport == Cardinality({p \in PriceRuns : Saved(p) /\ again[p]}) <= Cardinality(Adding)
=============================================================================
