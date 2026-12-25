------------------------------ MODULE SearchLine ------------------------------
\* Claim: the search line counts exactly the lookups that run, leaves nobody waiting while one
\* more may run, and answers players waiting with one search from one lookup.
\* Bounds: five players with two different searches, two lookups on Postgres and four in all.
\* The site allows 4 and 24, for searches with a pattern and again for all others. Each step is one turn of Node. Players let in come back from
\* their wait before the next turn, as promises do, and in any order.
\* Stands for: src/db/search/search-endpoint.ts and src/db/request-line.ts (both in apps/api).
\*   Arrive       answerSearch: take, and waitForSearch when it finds no place
\*   Give up      RequestLine.wait: the player leaves, or its time ends
\*   Resume       waitForSearch after `await place`, for a player let in
\*   Ask Postgres lookUp's beforePostgres, which answers "full" at the limit
\*   Finish       lookUp's finally block, which counts the lookup off Postgres and then
\*                gives its place back
\* apps/api/test/proofs/daemon-client-lines.test.ts plays the same steps on the real code.
EXTENDS Naturals, Sequences, FiniteSets, TLC

CONSTANTS Players, Texts, PostgresSlots, DaemonSlots, None

VARIABLES state, text, leader, onPostgres, line, active, postgres

vars == <<state, text, leader, onPostgres, line, active, postgres>>

Alike == Permutations(Players) \cup Permutations(Texts)

States == {"out", "waiting", "let in", "reading", "joined", "done"}
In(s) == {p \in Players : state[p] = s}
LimitWith(n) == IF n > 0 THEN PostgresSlots ELSE DaemonSlots
Limit == LimitWith(postgres)

TypeOK ==
    /\ state \in [Players -> States]
    /\ text \in [Players -> Texts]
    /\ leader \in [Players -> Players \cup {None}]
    /\ onPostgres \subseteq Players
    /\ line \in Seq(Players)
    /\ active \in 0..Cardinality(Players)
    /\ postgres \in 0..Cardinality(Players)

Init ==
    /\ state = [p \in Players |-> "out"]
    /\ text \in [Players -> Texts]
    /\ leader = [p \in Players |-> None]
    /\ onPostgres = {}
    /\ line = <<>>
    /\ active = 0
    /\ postgres = 0

Smaller(a, b) == IF a < b THEN a ELSE b
Woken(places, limit) ==
    LET free == IF limit > places THEN limit - places ELSE 0
    IN Smaller(free, Len(line))
ToSet(s) == {s[k] : k \in 1..Len(s)}
\* Everybody still waiting or let in with a search that no lookup has started for yet.
Group(t) == {p \in In("waiting") \cup In("let in") : text[p] = t /\ leader[p] = None}

\* Node runs what its promises settled before it takes the next event.
NextTurn == In("let in") = {}

Arrive(p) ==
    /\ NextTurn
    /\ state[p] = "out"
    /\ IF active < Limit
       THEN /\ active' = active + 1
            /\ state' = [state EXCEPT ![p] = "reading"]
            /\ line' = line
       ELSE /\ active' = active
            /\ state' = [state EXCEPT ![p] = "waiting"]
            \* A new player joins the end, and one sent back gets its old place.
            /\ \E k \in 0..Len(line) :
                 line' = SubSeq(line, 1, k) \o <<p>> \o SubSeq(line, k + 1, Len(line))
    /\ leader' = [leader EXCEPT ![p] = None]
    /\ UNCHANGED <<text, onPostgres, postgres>>

GiveUp(p) ==
    /\ NextTurn
    /\ state[p] = "waiting"
    /\ state' = [state EXCEPT ![p] = "done"]
    /\ line' = SelectSeq(line, LAMBDA q : q # p)
    /\ UNCHANGED <<text, leader, onPostgres, active, postgres>>

\* RequestLine.release: one place back, then the first in line are let in up to the limit.
Release(limit, after) ==
    LET n == Woken(active - 1, limit)
        woken == {line[k] : k \in 1..n}
    IN /\ active' = active - 1 + n
       /\ line' = SubSeq(line, n + 1, Len(line))
       /\ state' = [p \in Players |-> IF p \in woken THEN "let in" ELSE after[p]]

Resume(p) ==
    /\ state[p] = "let in"
    /\ IF leader[p] # None
       THEN \* Another of its group already looks up. It gives its place back.
            /\ Release(Limit, [state EXCEPT ![p] = "joined"])
            /\ UNCHANGED leader
       ELSE /\ leader' = [q \in Players |-> IF q \in Group(text[p]) THEN p ELSE leader[q]]
            /\ state' = [q \in Players |->
                IF q = p THEN "reading"
                ELSE IF q \in Group(text[p]) /\ state[q] = "waiting" THEN "joined"
                ELSE state[q]]
            /\ line' = SelectSeq(line, LAMBDA q : q \notin Group(text[p]))
            /\ UNCHANGED active
    /\ UNCHANGED <<text, onPostgres, postgres>>

\* What a lookup's end does to its players: `ends` for its own and those who share it.
Ended(p, ends) == [q \in Players |->
    IF q = p \/ (state[q] = "joined" /\ leader[q] = p) THEN ends ELSE state[q]]

AskPostgres(p) ==
    /\ NextTurn
    /\ state[p] = "reading"
    /\ p \notin onPostgres
    /\ IF postgres < PostgresSlots
       THEN /\ postgres' = postgres + 1
            /\ onPostgres' = onPostgres \cup {p}
            /\ UNCHANGED <<state, text, leader, line, active>>
       ELSE \* "full": each of its players goes back to the start of answerSearch.
            /\ Release(Limit, Ended(p, "out"))
            /\ UNCHANGED <<text, leader, onPostgres, postgres>>

Finish(p) ==
    /\ NextTurn
    /\ state[p] = "reading"
    /\ postgres' = postgres - (IF p \in onPostgres THEN 1 ELSE 0)
    /\ onPostgres' = onPostgres \ {p}
    /\ Release(LimitWith(postgres'), Ended(p, "done"))
    /\ UNCHANGED <<text, leader>>

Next == \E p \in Players :
    Arrive(p) \/ GiveUp(p) \/ Resume(p) \/ AskPostgres(p) \/ Finish(p)

Spec == Init /\ [][Next]_vars

CountsEveryLookup ==
    /\ active = Cardinality(In("reading") \cup In("let in"))
    /\ postgres = Cardinality(onPostgres)
    /\ onPostgres \subseteq In("reading")
    /\ postgres <= PostgresSlots
    /\ ToSet(line) = In("waiting") /\ Len(line) = Cardinality(In("waiting"))

SharersHaveALookup == \A p \in In("joined") :
    leader[p] # None /\ state[leader[p]] = "reading" /\ text[leader[p]] = text[p]

\* Players waiting with one search are one group, so its next lookup answers all of them.
OneGroupForEachSearch == \A p \in In("waiting") : leader[p] = None

NobodyWaitsForRoom == line # <<>> => active >= Limit
===============================================================================
