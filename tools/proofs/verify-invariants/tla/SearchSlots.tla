---------------------------- MODULE SearchSlots ----------------------------
(***************************************************************************)
(* Who may search, and who waits.                                          *)
(*                                                                         *)
(* Claims: a search gives its place back once, at most PostgresSlots run   *)
(* on Postgres and DaemonSlots in all, nobody waits while a place is free, *)
(* players wait in the order they came, a full line turns away nobody who  *)
(* came before one it keeps, players who ask the same search while waiting *)
(* share one read that goes on until they are answered, and every player   *)
(* is answered.                                                            *)
(*                                                                         *)
(* Stands for apps/api/src/db/search/search-endpoint.ts (answerSearch,     *)
(* lookUp, waitForSearch) and apps/api/src/db/request-line.ts (take, wait, *)
(* release). Long searches have a line and places of their own,             *)
(* apart from all others. The model holds for each of the two, and neither *)
(* takes a place from the other.                                           *)
(* JavaScript runs each step below without a pause. The steps              *)
(* after an `await` (Continue, Retry) come before the next arrival or      *)
(* timer, in any order here.                                               *)
(*                                                                         *)
(* Bounds: Players asks, any SameSearch of them alike, and Batches groups  *)
(* of waiting players. SearchSlotsFour.cfg has one player fewer, as that   *)
(* everyone is answered takes far longer to check. Left out: time (a wait  *)
(* may end at any moment), a site with no standby daemon, where nobody     *)
(* waits, the second try after a lost connection, which keeps its place,   *)
(* and each visitor's share (visitorTurn), a line of their own before      *)
(* this one, which is off by default.                                      *)
(* apps/api/test/proofs/search-sql-slots.test.ts runs the code with all    *)
(* but the second.                                                         *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Players, SameSearch, DaemonSlots, PostgresSlots, MaxWaiting, Batches

VARIABLES active, postgres, line, state, group, open, read, made,
    alike  \* the players who ask for the same search

vars == <<active, postgres, line, state, group, open, read, made, alike>>
groups == <<group, open, read, made>>

\* The players, numbered in the order they come, and what each asks for.
Asks == 1..Players
Searches == 0..Players
AskOf(p) == IF p \in alike THEN 0 ELSE p
Limit(onPostgres) == IF onPostgres > 0 THEN PostgresSlots ELSE DaemonSlots

Searching == {"daemon", "postgres"}
\* A player whose wait is over, for whom the code after `await place` hasn't run.
Resumes == {"woken", "refused", "retry"}
Settled == \A p \in Asks : state[p] \notin Resumes
\* The batch.waiting set of waitForSearch.
Grouped(b) == {p \in Asks : group[p] = b /\ state[p] \in {"waiting", "woken", "refused"}}

Init ==
    /\ active = 0 /\ postgres = 0 /\ line = <<>> /\ made = 0
    /\ state = [p \in Asks |-> "new"]
    /\ group = [p \in Asks |-> 0]
    /\ open = [a \in Searches |-> 0]
    /\ read = [b \in 1..Batches |-> "none"]
    /\ alike \in {some \in SUBSET Asks : Cardinality(some) = SameSearch}

\* RequestLine.release: the first in line are woken while a place is free.
WokenBy(left, limit) ==
    LET free == IF limit > left THEN limit - left ELSE 0
    IN IF free < Len(line) THEN free ELSE Len(line)
Woken(left, limit) == {line[i] : i \in 1..WokenBy(left, limit)}
\* Zeroes out dead per-player group numbers once answered, and unreachable batch read slots,
\* preserving exact reachability for every safety invariant, temporal property, and mutant.
CleanGroup(st, gr) == [q \in Asks |-> IF st[q] = "answered" THEN 0 ELSE gr[q]]
CleanRead(gr, op, rd) ==
    [b \in 1..Batches |->
        IF (\E q \in Asks : gr[q] = b) \/ (\E a \in Searches : op[a] = b)
        THEN rd[b] ELSE "none"]

Release(left, limit) ==
    /\ active' = left + WokenBy(left, limit)
    /\ line' = SubSeq(line, WokenBy(left, limit) + 1, Len(line))

\* answerSearch: RequestLine.take, or else waitForSearch as far as `await place`. A new player
\* joins the end of the line, and one sent back goes ahead of everyone who came later.
Ask(p) ==
    LET a == AskOf(p)
        b == IF open[a] # 0 THEN open[a] ELSE made + 1
        ahead == Cardinality({i \in 1..Len(line) : line[i] < p})
        full == Len(line) >= MaxWaiting /\ ahead = Len(line)
    IN IF active < Limit(postgres)
       THEN /\ active' = active + 1
            /\ state' = [state EXCEPT ![p] = "daemon"]
            /\ group' = [group EXCEPT ![p] = 0]
            /\ UNCHANGED <<postgres, line, open, read, made>>
       ELSE IF full \/ b > Batches
       THEN /\ state' = [state EXCEPT ![p] = "answered"]
            /\ UNCHANGED <<active, postgres, line, groups>>
       ELSE /\ state' = [state EXCEPT ![p] = "waiting"]
            /\ line' = SubSeq(line, 1, ahead) \o <<p>> \o SubSeq(line, ahead + 1, Len(line))
            /\ group' = [group EXCEPT ![p] = b]
            /\ open' = [open EXCEPT ![a] = b]
            /\ made' = IF b > made THEN b ELSE made
            /\ UNCHANGED <<active, postgres, read>>

Arrive(p) ==
    /\ Settled /\ state[p] = "new" /\ \A q \in 1..p - 1 : state[q] # "new"
    /\ Ask(p)
Retry(p) == state[p] = "retry" /\ Ask(p)

\* The daemon stays silent: lookUp's beforePostgres takes one of Postgres's places.
UsePostgres(p) ==
    /\ state[p] = "daemon" /\ postgres < PostgresSlots
    /\ postgres' = postgres + 1
    /\ state' = [state EXCEPT ![p] = "postgres"]
    /\ UNCHANGED <<active, line, groups>>

\* lookUp's finally, which counts a search off Postgres before it frees its place, then the
\* players answerBy answers from the same read.
End(p, how) ==
    LET after == IF state[p] = "postgres" THEN postgres - 1 ELSE postgres
        limit == Limit(after)
        then == IF how = "full" THEN "retry" ELSE "answered"
        sharing == {q \in Asks : state[q] = "sharing" /\ group[q] = group[p]}
    IN /\ Release(active - 1, limit)
       /\ postgres' = after
       /\ state' = [q \in Asks |->
             IF q = p \/ q \in sharing THEN then
             ELSE IF q \in Woken(active - 1, limit) THEN "woken" ELSE state[q]]
       /\ group' = CleanGroup(state', group)
       /\ read' = CleanRead(group', open, IF group[p] = 0 THEN read ELSE [read EXCEPT ![group[p]] = how])
       /\ UNCHANGED <<open, made>>

Finish(p) == state[p] \in Searching /\ End(p, "answered")
PostgresIsFull(p) == state[p] = "daemon" /\ postgres = PostgresSlots /\ End(p, "full")

\* A player's four seconds end, or they leave.
StopWaiting(p) ==
    /\ Settled /\ state[p] = "waiting"
    /\ state' = [state EXCEPT ![p] = "refused"]
    /\ line' = SelectSeq(line, LAMBDA q : q # p)
    /\ UNCHANGED <<active, postgres, groups>>

FromRead(b) ==
    CASE read[b] = "going" -> "sharing"
      [] read[b] = "full" -> "retry"
      [] OTHER -> "answered"

\* waitForSearch after `await place`.
Continue(p) ==
    LET b == group[p]
        others == Grouped(b) \ {p}
        limit == Limit(postgres)
    IN \/ /\ state[p] = "woken" /\ read[b] # "none"
          /\ Release(active - 1, limit)
          /\ state' = [q \in Asks |->
                IF q = p THEN FromRead(b)
                ELSE IF q \in Woken(active - 1, limit) THEN "woken" ELSE state[q]]
          /\ group' = CleanGroup(state', group)
          /\ read' = CleanRead(group', open, read)
          /\ UNCHANGED <<postgres, open, made>>
       \/ /\ state[p] = "woken" /\ read[b] = "none"
          /\ read' = [read EXCEPT ![b] = "going"]
          /\ open' = [open EXCEPT ![AskOf(p)] = 0]
          /\ state' = [q \in Asks |->
                IF q = p THEN "daemon"
                ELSE IF q \in others /\ state[q] = "waiting" THEN "refused" ELSE state[q]]
          /\ line' = SelectSeq(line, LAMBDA q : q \notin others)
          /\ UNCHANGED <<active, postgres, group, made>>
       \/ /\ state[p] = "refused" /\ read[b] # "none"
          /\ state' = [state EXCEPT ![p] = FromRead(b)]
          /\ group' = CleanGroup(state', group)
          /\ read' = CleanRead(group', open, read)
          /\ UNCHANGED <<active, postgres, line, open, made>>
       \/ /\ state[p] = "refused" /\ read[b] = "none"
          /\ state' = [state EXCEPT ![p] = "answered"]
          /\ open' = IF others = {} THEN [open EXCEPT ![AskOf(p)] = 0] ELSE open
          /\ group' = CleanGroup(state', group)
          /\ read' = CleanRead(group', open', read)
          /\ UNCHANGED <<active, postgres, line, made>>

Next ==
    /\ UNCHANGED alike
    /\ \E p \in Asks :
          \/ Arrive(p) \/ Retry(p) \/ UsePostgres(p) \/ Finish(p) \/ PostgresIsFull(p)
          \/ StopWaiting(p) \/ Continue(p)

\* The four progress actions for a given player are mutually exclusive by state[p]
\* ("retry", "woken"|"refused", "waiting", "daemon"|"postgres"), so a single WF per
\* player is logically equivalent to four separate WFs while cutting TLC's fairness work 4x.
PlayerProgress(p) ==
    UNCHANGED alike /\ (Retry(p) \/ Continue(p) \/ StopWaiting(p) \/ Finish(p) \/ PostgresIsFull(p))

Fair == \A p \in Asks : WF_vars(PlayerProgress(p))

Spec == Init /\ [][Next]_vars /\ Fair

In(states) == Cardinality({p \in Asks : state[p] \in states})

TypeOK ==
    /\ active \in 0..Players /\ postgres \in 0..Players /\ made \in 0..Batches
    /\ state \in [Asks -> {"new", "waiting", "woken", "refused", "retry", "daemon",
                           "postgres", "sharing", "answered"}]
    /\ group \in [Asks -> 0..Batches] /\ open \in [Searches -> 0..Batches]
    /\ read \in [1..Batches -> {"none", "going", "answered", "full"}]

\* No place is leaked, given back twice or held by two.
EveryPlaceIsHeld ==
    /\ active = In(Searching \cup {"woken"})
    /\ postgres = In({"postgres"})

WithinTheLimits == active <= DaemonSlots /\ postgres <= PostgresSlots

\* A player sharing a read is answered by it, so it must go on, and be the only one.
SharedReadGoesOn ==
    /\ \A p \in Asks : state[p] = "sharing" =>
          /\ read[group[p]] = "going"
          /\ \E q \in Asks : state[q] \in Searching /\ group[q] = group[p]
    /\ \A b \in 1..Batches :
          Cardinality({p \in Asks : state[p] \in Searching /\ group[p] = b}) <= 1

\* A new player joins only a group that still waits, and an empty one is forgotten.
OpenGroupsWait ==
    \A a \in Searches : open[a] # 0 => read[open[a]] = "none" /\ Grouped(open[a]) # {}

LineIsWaiting ==
    /\ {line[i] : i \in 1..Len(line)} = {p \in Asks : state[p] = "waiting"}
    /\ Len(line) = In({"waiting"})

InOrder == \A i, j \in 1..Len(line) : i < j => line[i] < line[j]

\* This model has only Batches groups, and turns away a player who needs one more.
FullLineKeepsTheFirst ==
    [][\A p \in Asks :
          state[p] \in {"new", "retry"} /\ state'[p] = "answered" /\ made < Batches =>
             \A q \in Asks : state[q] = "waiting" => q < p]_vars

NoIdlePlace == Settled /\ line # <<>> => active >= Limit(postgres)

\* Asks is finite, no player ever returns to "new", and "answered" is absorbing, so every
\* arrived player eventually reaching "answered" is equivalent to eventually staying in
\* {"new", "answered"} (1 temporal tableau branch instead of Players branches).
EveryoneIsAnswered == <>[](\A p \in Asks : state[p] \in {"new", "answered"})
=============================================================================
