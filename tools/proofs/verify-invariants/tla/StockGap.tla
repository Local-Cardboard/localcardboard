------------------------------ MODULE StockGap ------------------------------
(***************************************************************************)
(* Stock lines a stock update leaves out because their printing isn't in   *)
(* the snapshot it updates: `read` in apps/api/searchd/src/stock.rs, and   *)
(* how apps/api/src/db/publish-search.ts chooses between a stock update    *)
(* and a full build. The revisions are `recordSearchChange`'s, in          *)
(* apps/api/src/db/import-run.ts.                                          *)
(*                                                                         *)
(* Claim (Filled): after a publication left lines out, the next one is a   *)
(* full build, which reads their printings. That build waits for somebody  *)
(* to allow it unless LCB_SEARCH_FULL_BUILD is "allow".                    *)
(*                                                                         *)
(* Bounds: Imports imports, Publications publications. An import records   *)
(* its change in the transaction that makes it. verify-search-fallback's   *)
(* Publication.tla covers the daemons and the generations.                 *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS Imports, Publications

VARIABLES
    revision, full, published,  \* `search_publication`
    printings,  \* how many printings there are, numbered as they were added
    lines,      \* the printings with a stock line
    known,      \* the printings in the snapshot are 1..known
    omitted,    \* the printings whose lines it was made without
    confirmed,  \* the snapshot is the one last acknowledged
    stage, change, made, runs  \* the publisher's step, what it read, its new snapshot

database == <<revision, full, published, printings, lines>>
vars == <<database, known, omitted, confirmed, stage, change, made, runs>>

Init ==
    /\ revision = 0 /\ full = 0 /\ published = 0
    /\ printings = 1 /\ lines = {1} /\ known = 1 /\ omitted = {} /\ confirmed = TRUE
    /\ stage = "idle" /\ change = [revision |-> 0, published |-> 0, full |-> 0]
    /\ made = [known |-> 1, omitted |-> {}] /\ runs = 0

Imported ==
    /\ revision < Imports
    /\ revision' = revision + 1
    /\ UNCHANGED <<published, known, omitted, confirmed, stage, change, made, runs>>

\* New printings are only ever saved with `refresh: "full"`.
ImportCards ==
    /\ Imported
    /\ printings' = printings + 1
    /\ full' = revision'
    /\ UNCHANGED lines

\* A line's printing is there before it (its foreign key).
ImportStock ==
    /\ Imported
    /\ \E p \in 1..printings : lines' = lines \cup {p}
    /\ UNCHANGED <<printings, full>>

ReadChange ==
    /\ stage = "idle" /\ runs < Publications
    /\ change' = [revision |-> revision, published |-> published, full |-> full]
    /\ stage' = "chosen" /\ runs' = runs + 1
    /\ UNCHANGED <<database, known, omitted, confirmed, made>>

IsStock == confirmed /\ change.full <= change.published

\* The snapshot is made from the tables as they are now, not as they were when the change
\* was read.
Make ==
    /\ stage = "chosen"
    /\ made' = IF IsStock THEN [known |-> known, omitted |-> lines \ (1..known)]
               ELSE [known |-> printings, omitted |-> {}]
    /\ stage' = "made"
    /\ UNCHANGED <<database, known, omitted, confirmed, change, runs>>

Install ==
    /\ stage = "made"
    /\ known' = made.known /\ omitted' = made.omitted /\ confirmed' = FALSE
    /\ stage' = "installed"
    /\ UNCHANGED <<database, change, made, runs>>

Acknowledge ==
    /\ stage = "installed"
    /\ published' = change.revision
    /\ confirmed' = TRUE /\ stage' = "idle"
    /\ UNCHANGED <<revision, full, printings, lines, known, omitted, change, made, runs>>

Stop ==
    /\ stage # "idle"
    /\ stage' = "idle"
    /\ UNCHANGED <<database, known, omitted, confirmed, change, made, runs>>

Next ==
    \/ ImportCards \/ ImportStock \/ ReadChange \/ Make \/ Install \/ Acknowledge \/ Stop
    \/ revision = Imports /\ runs = Publications /\ stage = "idle" /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars

\* The choice `ReadChange` would come to now
Filled == stage = "idle" /\ omitted # {} => ~confirmed \/ full > published

KnownPrintings == omitted \subseteq (known + 1)..printings

=============================================================================
