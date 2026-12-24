--------------------------- MODULE SymbolImports ---------------------------
(* Claim: however two runs of import:set-symbols overlap, neither asks Scryfall for a
   symbol that is already stored, as long as Postgres keeps each run's session.

   Bounds: SymbolImports.cfg has two runs, three symbols and any starting store. Each
   request can fail. A run can be killed at any point, with its save on the way or not.

   What each action stands for, in apps/api/src:
     Lock        runImport's load, db/import-run.ts: SELECT ... FROM pg_advisory_lock
     List        source.find, lib/scryfall/set-symbols.ts: readWantedSymbols
     Ask         source.read, lib/scryfall/set-symbols.ts: fetchSvg, or a problem
     SendSave    saveWithRow, db/import-run.ts: the transaction with saveSetSymbols
     Commit      Postgres commits that transaction
     Close       withSession, db/client.ts: client.end() frees the lock
     Kill        the process dies. Postgres notices later (EndSession)
     LoseSession Postgres ends the session of a run that goes on
   Left out: the pace between requests, the limit of ten problems and the run log. *)
EXTENDS FiniteSets

CONSTANTS Runs, Symbols, Nobody

\* readWantedSymbols runs in the callback that load calls after it has the lock.
ListsUnderLock == TRUE
\* A run reads files for minutes without a word to Postgres, so it can't tell.
PostgresKeepsSessions == TRUE

VARIABLES stored, owner, at, open, wanted, asked, got, saving, askedForStored

vars == <<stored, owner, at, open, wanted, asked, got, saving, askedForStored>>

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

LockStep == IF ListsUnderLock THEN "start" ELSE "half"
ListStep == IF ListsUnderLock THEN "half" ELSE "start"
After(step) == IF step = "start" THEN "half" ELSE "reading"

Lock(r) ==
    /\ at[r] = LockStep /\ open[r] /\ owner = Nobody
    /\ owner' = r
    /\ at' = [at EXCEPT ![r] = After(LockStep)]
    /\ UNCHANGED <<stored, open, wanted, asked, got, saving, askedForStored>>

List(r) ==
    /\ at[r] = ListStep /\ open[r]
    /\ wanted' = [wanted EXCEPT ![r] = Symbols \ stored]
    /\ at' = [at EXCEPT ![r] = After(ListStep)]
    /\ UNCHANGED <<stored, owner, open, asked, got, saving, askedForStored>>

Ask(r, s) ==
    /\ at[r] = "reading" /\ s \in wanted[r] \ asked[r]
    /\ asked' = [asked EXCEPT ![r] = @ \cup {s}]
    /\ \E answered \in BOOLEAN :
         got' = [got EXCEPT ![r] = IF answered THEN @ \cup {s} ELSE @]
    /\ askedForStored' = (askedForStored \/ s \in stored)
    /\ UNCHANGED <<stored, owner, at, open, wanted, saving>>

SendSave(r) ==
    /\ at[r] = "reading" /\ asked[r] = wanted[r]
    /\ at' = [at EXCEPT ![r] = IF open[r] THEN "saving" ELSE "over"]
    /\ saving' = [saving EXCEPT ![r] = open[r]]
    /\ UNCHANGED <<stored, owner, open, wanted, asked, got, askedForStored>>

Commit(r) ==
    /\ saving[r] /\ open[r]
    /\ stored' = stored \cup got[r]
    /\ saving' = [saving EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<owner, at, open, wanted, asked, got, askedForStored>>

EndsSession(r) ==
    /\ open' = [open EXCEPT ![r] = FALSE]
    /\ saving' = [saving EXCEPT ![r] = FALSE]
    /\ owner' = IF owner = r THEN Nobody ELSE owner

Close(r) ==
    /\ at[r] = "saving" /\ ~saving[r]
    /\ at' = [at EXCEPT ![r] = "over"]
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, wanted, asked, got, askedForStored>>

Kill(r) ==
    /\ at[r] # "over"
    /\ at' = [at EXCEPT ![r] = "over"]
    /\ UNCHANGED <<stored, owner, open, wanted, asked, got, saving, askedForStored>>

\* A save on its way may have reached Postgres (Commit first) or not.
EndSession(r) ==
    /\ at[r] = "over" /\ open[r]
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, at, wanted, asked, got, askedForStored>>

LoseSession(r) ==
    /\ ~PostgresKeepsSessions /\ open[r] /\ at[r] = "reading"
    /\ EndsSession(r)
    /\ UNCHANGED <<stored, at, wanted, asked, got, askedForStored>>

Over ==
    /\ \A r \in Runs : at[r] = "over" /\ ~open[r]
    /\ UNCHANGED vars

Next ==
    \/ Over
    \/ \E r \in Runs :
         \/ Lock(r) \/ List(r) \/ SendSave(r) \/ Commit(r) \/ Close(r)
         \/ Kill(r) \/ EndSession(r) \/ LoseSession(r)
         \/ \E s \in Symbols : Ask(r, s)

Spec == Init /\ [][Next]_vars

AsksForNothingStored == ~askedForStored

\* Only the owner of the lock can still save, so no save replaces a later run's.
OnlyTheOwnerSaves == \A r \in Runs : saving[r] /\ open[r] => owner = r
=============================================================================
