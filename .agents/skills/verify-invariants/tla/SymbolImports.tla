--------------------------- MODULE SymbolImports ---------------------------
(* Claims, however two runs of import:set-symbols overlap:
   - A run that has its Postgres session asks Scryfall for no symbol that is already stored
     (AsksForNothingStored).
   - A run that lost its session, and so its lock, asks for one more symbol at most
     (StopsWithoutItsSession).

   Bounds: SymbolImports.cfg has two runs, three symbols and any starting store. Each
   request can fail. A run can be killed or lose its session at any point, with its save on
   the way or not.

   What each action stands for, in apps/api/src:
     Lock        runImport's load, db/import-run.ts: SELECT ... FROM pg_advisory_lock
     List        source.find, lib/scryfall/set-symbols.ts: readWantedSymbols
     Check       source.read, lib/scryfall/set-symbols.ts: checkSession, before each request
     Ask         source.read, lib/scryfall/set-symbols.ts: fetchSvg, or a problem
     SendSave    saveWithRow, db/import-run.ts: the transaction with saveSetSymbols
     Commit      Postgres commits that transaction
     Close       withSession, db/client.ts: client.end() frees the lock
     Kill        the process dies. Postgres notices later (EndSession)
     LoseSession Postgres ends the session of a run that goes on
   Left out: the pace between requests, the limit of ten problems and the run log. *)
EXTENDS FiniteSets, Naturals, TLC

CONSTANTS Runs, Symbols, Nobody

\* readWantedSymbols runs in the callback that load calls after it has the lock.
ListsUnderLock == TRUE
ChecksBeforeEachRequest == TRUE

VARIABLES stored, owner, at, open, wanted, asked, got, saving, askedForStored,
          checked, \* whether each run has checked its session since its last request
          late     \* how many symbols each run asked for without a session

vars == <<stored, owner, at, open, wanted, asked, got, saving, askedForStored, checked, late>>

Alike == Permutations(Runs) \cup Permutations(Symbols)

TypeOK ==
    /\ stored \subseteq Symbols
    /\ owner \in Runs \cup {Nobody}
    /\ at \in [Runs -> {"start", "half", "reading", "saving", "over"}]
    /\ open \in [Runs -> BOOLEAN]
    /\ wanted \in [Runs -> SUBSET Symbols]
    /\ asked \in [Runs -> SUBSET Symbols]
    /\ got \in [Runs -> SUBSET Symbols]
    /\ saving \in [Runs -> BOOLEAN]
    /\ askedForStored \in BOOLEAN
    /\ checked \in [Runs -> BOOLEAN]
    /\ late \in [Runs -> 0..Cardinality(Symbols)]

Init ==
    /\ stored \in SUBSET Symbols
    /\ owner = Nobody
    /\ at = [r \in Runs |-> "start"]
    /\ open = [r \in Runs |-> TRUE]
    /\ wanted = [r \in Runs |-> {}]
    /\ asked = [r \in Runs |-> {}]
    /\ got = [r \in Runs |-> {}]
    /\ saving = [r \in Runs |-> FALSE]
    /\ askedForStored = FALSE
    /\ checked = [r \in Runs |-> FALSE]
    /\ late = [r \in Runs |-> 0]

LockStep == IF ListsUnderLock THEN "start" ELSE "half"
ListStep == IF ListsUnderLock THEN "half" ELSE "start"
After(step) == IF step = "start" THEN "half" ELSE "reading"

Lock(r) ==
    /\ at[r] = LockStep /\ open[r] /\ owner = Nobody
    /\ owner' = r
    /\ at' = [at EXCEPT ![r] = After(LockStep)]
    /\ UNCHANGED <<stored, open, wanted, asked, got, saving, askedForStored, checked, late>>

List(r) ==
    /\ at[r] = ListStep /\ open[r]
    /\ wanted' = [wanted EXCEPT ![r] = Symbols \ stored]
    /\ at' = [at EXCEPT ![r] = After(ListStep)]
    /\ UNCHANGED <<stored, owner, open, asked, got, saving, askedForStored, checked, late>>

\* A run whose session has ended fails here.
Check(r) ==
    /\ at[r] = "reading" /\ asked[r] # wanted[r] /\ ~checked[r]
    /\ IF open[r] \/ ~ChecksBeforeEachRequest
       THEN checked' = [checked EXCEPT ![r] = TRUE] /\ UNCHANGED at
       ELSE at' = [at EXCEPT ![r] = "over"] /\ UNCHANGED checked
    /\ UNCHANGED <<stored, owner, open, wanted, asked, got, saving, askedForStored, late>>

Ask(r, s) ==
    /\ at[r] = "reading" /\ s \in wanted[r] \ asked[r] /\ checked[r]
    /\ asked' = [asked EXCEPT ![r] = @ \cup {s}]
    /\ \E answered \in BOOLEAN :
         got' = [got EXCEPT ![r] = IF answered THEN @ \cup {s} ELSE @]
    /\ askedForStored' = (askedForStored \/ (open[r] /\ s \in stored))
    /\ checked' = [checked EXCEPT ![r] = FALSE]
    /\ late' = [late EXCEPT ![r] = IF open[r] THEN @ ELSE @ + 1]
    /\ UNCHANGED <<stored, owner, at, open, wanted, saving>>

SendSave(r) ==
    /\ at[r] = "reading" /\ asked[r] = wanted[r]
    /\ at' = [at EXCEPT ![r] = IF open[r] THEN "saving" ELSE "over"]
    /\ saving' = [saving EXCEPT ![r] = open[r]]
    /\ UNCHANGED <<stored, owner, open, wanted, asked, got, askedForStored, checked, late>>

Commit(r) ==
    /\ saving[r] /\ open[r]
    /\ stored' = stored \cup got[r]
    /\ saving' = [saving EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<owner, at, open, wanted, asked, got, askedForStored, checked, late>>

EndsSession(r) ==
    /\ open' = [open EXCEPT ![r] = FALSE]
    /\ saving' = [saving EXCEPT ![r] = FALSE]
    /\ owner' = IF owner = r THEN Nobody ELSE owner

Close(r) ==
    /\ at[r] = "saving" /\ ~saving[r]
    /\ at' = [at EXCEPT ![r] = "over"]
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, wanted, asked, got, askedForStored, checked, late>>

Kill(r) ==
    /\ at[r] # "over"
    /\ at' = [at EXCEPT ![r] = "over"]
    /\ UNCHANGED <<stored, owner, open, wanted, asked, got, saving, askedForStored, checked, late>>

\* A save on its way may have reached Postgres (Commit first) or not.
EndSession(r) ==
    /\ at[r] = "over" /\ open[r]
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, at, wanted, asked, got, askedForStored, checked, late>>

LoseSession(r) ==
    /\ open[r] /\ at[r] = "reading"
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, at, wanted, asked, got, askedForStored, checked, late>>

Over ==
    /\ \A r \in Runs : at[r] = "over" /\ ~open[r]
    /\ UNCHANGED vars

Next ==
    \/ Over
    \/ \E r \in Runs :
         \/ Lock(r) \/ List(r) \/ SendSave(r) \/ Commit(r) \/ Close(r)
         \/ Kill(r) \/ EndSession(r) \/ LoseSession(r)
         \/ Check(r) \/ \E s \in Symbols : Ask(r, s)

Spec == Init /\ [][Next]_vars

AsksForNothingStored == ~askedForStored

StopsWithoutItsSession == \A r \in Runs : late[r] <= 1

\* Only the owner of the lock can still save, so no save replaces a later run's.
OnlyTheOwnerSaves == \A r \in Runs : saving[r] /\ open[r] => owner = r
=============================================================================
