------------------------------ MODULE DeckGate ------------------------------
(***************************************************************************)
(* How several processes share Moxfield's one request a second through the *)
(* pacing row in Postgres.                                                 *)
(*                                                                         *)
(* Claims: the next request waits a full gap after the last one ended      *)
(* (GapKept), requests start a gap apart even when a sender dies or its    *)
(* claim is slow (StartsApart), a late finish never frees another          *)
(* process's reservation (OwnLease), and nothing is reserved during a      *)
(* saved pause (PauseKept). EveryPauseKept is stronger: nobody sends from  *)
(* the moment Moxfield asks for a pause. It holds only while no finish     *)
(* fails and claims come back quickly. A pause that could not be saved is  *)
(* lost, as counterexamples/deck.test.ts shows on the real code.           *)
(*                                                                         *)
(* Each action names the code it stands for, in apps/api/src/lib/moxfield. *)
(* The row lock makes a claim and a finish one step each. Every time is    *)
(* kept as the whole units left or passed on the database clock, so the    *)
(* model runs forever in finitely many states. The clock never goes back.  *)
(* A lease is known by who holds it: smt/deck.py proves a claim never gets *)
(* the lease of one still unfinished, and the bounds below for the real    *)
(* constants. A process sends one request at a time:                       *)
(* apps/api/test/proofs/deck-moxfield.test.ts runs the real gate for that. *)
(* The configs keep the real order, Gap < Lease - MaxWait and              *)
(* Lease < MaxWait + Timeout.                                              *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Procs, Nobody, Gap, Lease, MaxWait, Timeout, Pause,
          SlowClaim,     \* The longest a claim takes to come back.
          SlowFinish,    \* The longest the update that ends a call takes.
          LosesFinish,   \* Whether the update that ends a call can fail.
          Crashes        \* Whether a process can die and start again.

VARIABLES row,      \* Time left on the reservation, the gap and the pause, and the holder.
          proc,     \* Each process's step, and its own memory of the gap and the pause.
          since,    \* Time since any request last started and last ended, up to Gap.
          asked,    \* Time left on the last pause Moxfield asked for.
          saved,    \* Time left on the last pause saved.
          broken    \* The laws a step has broken.

vars == <<row, proc, since, asked, saved, broken>>

Max(a, b) == IF a > b THEN a ELSE b
Less(a) == IF a > 0 THEN a - 1 ELSE 0
More(a, most) == IF a < most THEN a + 1 ELSE most
Steps == {"idle", "waiting", "claimed", "sending", "answered"}

\* waited: since the call began. age: since the current step began.
Idle(gap, paused) == [at |-> "idle", waited |-> 0, age |-> 0, limited |-> FALSE,
                      gap |-> gap, paused |-> paused]
Rest(p) == Idle(proc[p].gap, proc[p].paused)

Init ==
    /\ row = [reserved |-> 0, holder |-> Nobody, gap |-> 0, paused |-> 0]
    /\ proc = [p \in Procs |-> Idle(0, 0)]
    /\ since = [started |-> Gap, ended |-> Gap]
    /\ asked = 0 /\ saved = 0
    /\ broken = {}

\* run and letNextIn in gate.ts: a link's turn comes a gap after this process's last call.
Begin(p) ==
    /\ proc[p].at = "idle" /\ proc[p].gap = 0 /\ proc[p].paused = 0
    /\ proc' = [proc EXCEPT ![p].at = "waiting"]
    /\ UNCHANGED <<row, since, asked, saved, broken>>

\* claimMoxfieldSlot in pace.ts, when the row is free.
Claim(p) ==
    /\ proc[p].at = "waiting"
    /\ row.paused = 0 /\ row.reserved = 0 /\ row.gap = 0
    /\ row' = [row EXCEPT !.reserved = Lease, !.holder = p]
    /\ proc' = [proc EXCEPT ![p].at = "claimed", ![p].age = 0]
    /\ broken' = broken \cup (IF saved > 0 THEN {"saved pause"} ELSE {})
    /\ UNCHANGED <<since, asked, saved>>

\* claimSlot in gate.ts: a pause found in the row, or no turn before the deadline.
Refuse(p) ==
    /\ proc[p].at = "waiting"
    /\ row.paused > 0 \/ proc[p].waited >= MaxWait
    /\ proc' = [proc EXCEPT ![p] = Idle(proc[p].gap, Max(proc[p].paused, row.paused))]
    /\ UNCHANGED <<row, since, asked, saved, broken>>

\* The deadline check in claimSlot, then send() in run.
Send(p) ==
    /\ proc[p].at = "claimed"
    /\ proc[p].waited <= MaxWait
    /\ proc' = [proc EXCEPT ![p].at = "sending", ![p].age = 0]
    /\ since' = [since EXCEPT !.started = 0]
    /\ broken' = broken
         \cup (IF since.ended < Gap \/ \E q \in Procs : proc[q].at = "sending"
               THEN {"gap"} ELSE {})
         \cup (IF since.started < Gap THEN {"start"} ELSE {})
         \cup (IF asked > 0 THEN {"pause"} ELSE {})
    /\ UNCHANGED <<row, asked, saved>>

\* finishMoxfieldSlot in pace.ts. It frees the reservation only if it is still this one.
Finished(p, gap, pause) ==
    [reserved |-> IF row.holder = p THEN 0 ELSE row.reserved,
     holder |-> IF row.holder = p THEN Nobody ELSE row.holder,
     gap |-> Max(row.gap, gap),
     paused |-> Max(row.paused, pause)]

FreesAnother(p) ==
    /\ row.holder \in Procs \ {p}
    /\ proc[row.holder].at \in {"claimed", "sending", "answered"}
    /\ row'.reserved < row.reserved

\* claimSlot's "unsent" finish, for a claim that came back past the deadline.
GiveBack(p) ==
    /\ proc[p].at = "claimed"
    /\ proc[p].waited > MaxWait
    /\ row' = Finished(p, 0, 0)
    /\ proc' = [proc EXCEPT ![p] = Rest(p)]
    /\ broken' = broken \cup (IF FreesAnother(p) THEN {"lease"} ELSE {})
    /\ UNCHANGED <<since, asked, saved>>

\* sendDeckRequest settles within Timeout. The process remembers the pause at once.
Answer(p) ==
    /\ proc[p].at = "sending"
    /\ \E limited \in BOOLEAN :
         /\ proc' = [proc EXCEPT ![p].at = "answered", ![p].age = 0, ![p].limited = limited,
                                 ![p].gap = Gap,
                                 ![p].paused = IF limited THEN Pause ELSE @]
         /\ asked' = IF limited THEN Pause ELSE asked
    /\ since' = [since EXCEPT !.ended = 0]
    /\ UNCHANGED <<row, saved, broken>>

Finish(p) ==
    /\ proc[p].at = "answered"
    /\ row' = Finished(p, Gap, IF proc[p].limited THEN Pause ELSE 0)
    /\ saved' = IF proc[p].limited THEN Pause ELSE saved
    /\ proc' = [proc EXCEPT ![p] = Rest(p)]
    /\ broken' = broken \cup (IF FreesAnother(p) THEN {"lease"} ELSE {})
    /\ UNCHANGED <<since, asked>>

\* The update rejects, as when the connection breaks. Only this process knows the pause.
LoseFinish(p) ==
    /\ LosesFinish
    /\ proc[p].at = "answered"
    /\ proc' = [proc EXCEPT ![p] = Rest(p)]
    /\ UNCHANGED <<row, since, asked, saved, broken>>

\* The process stops, its request with it, and starts again with an empty gate.
Crash(p) ==
    /\ Crashes
    /\ proc' = [proc EXCEPT ![p] = Idle(0, 0)]
    /\ since' = IF proc[p].at = "sending" THEN [since EXCEPT !.ended = 0] ELSE since
    /\ row' = [row EXCEPT !.holder = IF @ = p THEN Nobody ELSE @]
    /\ UNCHANGED <<asked, saved, broken>>

Tick ==
    /\ \A p \in Procs :
         /\ proc[p].at = "claimed" => proc[p].age < SlowClaim
         /\ proc[p].at = "sending" => proc[p].age < Timeout
         /\ proc[p].at = "answered" => proc[p].age < SlowFinish
    /\ row' = [row EXCEPT !.reserved = Less(@), !.gap = Less(@), !.paused = Less(@)]
    /\ proc' = [p \in Procs |->
         [proc[p] EXCEPT
            !.waited = IF proc[p].at \in {"waiting", "claimed"} THEN More(@, MaxWait + 1) ELSE 0,
            !.age = IF proc[p].at \in {"claimed", "sending", "answered"} THEN @ + 1 ELSE 0,
            !.gap = Less(@), !.paused = Less(@)]]
    /\ since' = [started |-> More(since.started, Gap), ended |-> More(since.ended, Gap)]
    /\ asked' = Less(asked) /\ saved' = Less(saved)
    /\ UNCHANGED broken

Next == Tick \/ \E p \in Procs :
    \/ Begin(p) \/ Claim(p) \/ Refuse(p) \/ Send(p) \/ GiveBack(p)
    \/ Answer(p) \/ Finish(p) \/ LoseFinish(p) \/ Crash(p)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ row.reserved \in 0..Lease /\ row.gap \in 0..Gap /\ row.paused \in 0..Pause
    /\ row.holder \in Procs \cup {Nobody}
    /\ \A p \in Procs : proc[p].at \in Steps
GapKept == "gap" \notin broken
StartsApart == "start" \notin broken
OwnLease == "lease" \notin broken
PauseKept == "saved pause" \notin broken
EveryPauseKept == "pause" \notin broken
=============================================================================
