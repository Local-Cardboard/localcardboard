------------------------------ MODULE DeckGate ------------------------------
(***************************************************************************)
(* How several processes share Moxfield's one request a second through the *)
(* pacing row in Postgres.                                                 *)
(*                                                                         *)
(* Claims: the next request waits a full gap after the last one ended      *)
(* (GapKept), even when a sender dies, a claim comes back late or is       *)
(* cancelled, or the end of a call is stored late. A late save never frees *)
(* another reservation (OwnLease) or shortens a stored pause               *)
(* (StoredPauseKept). Nothing is reserved during a stored pause            *)
(* (PauseKept), a process keeps a pause it knows (KnownPauseKept), and a   *)
(* pause Moxfield asked for is stored or still being stored (PauseStored). *)
(* A reservation whose request is over is still being freed                *)
(* (ReservationFreed). EveryPauseKept is stronger than PauseStored: nobody *)
(* sends from the moment Moxfield asks for a pause. It holds while each    *)
(* end is stored before its reservation runs out. A process that dies      *)
(* first takes what it had left to save along.                             *)
(*                                                                         *)
(* Each action names the code it stands for, in apps/api/src/lib/moxfield. *)
(* The row lock makes a claim and a save one step each. Every time is kept *)
(* as the whole units left or passed on the database clock, so the model   *)
(* runs forever in finitely many states. The clock never goes back.        *)
(* smt/deck.py proves that a claim never gets the lease of one still       *)
(* unfinished, and the bounds below for the real constants. A process      *)
(* sends one request at a time: apps/api/test/proofs/deck-moxfield.test.ts *)
(* runs the real gate for that. The configs keep the real order,           *)
(* ClaimWait + Timeout + Gap <= Lease.                                     *)
(***************************************************************************)
EXTENDS Naturals, TLC

CONSTANTS Procs, Nobody, Unsent, Gap, Lease, ClaimWait, Timeout, Pause,
          SavesInTime    \* Whether each call's end is stored before its reservation runs out.

VARIABLES row,      \* Time left on the reservation, the gap and the pause, and the holder.
          proc,     \* Each process's step, and its own memory of the gap and the pause.
          save,     \* The end of each process's last call, until it is stored.
          since,    \* Time since a request last ended, up to Gap.
          asked,    \* Time left on the last pause Moxfield asked for.
          stored,   \* Time left on the longest pause stored.
          broken    \* The laws a step has broken.

vars == <<row, proc, save, since, asked, stored, broken>>

Alike == Permutations(Procs)

Max(a, b) == IF a > b THEN a ELSE b
Less(a) == IF a > 0 THEN a - 1 ELSE 0
More(a, most) == IF a < most THEN a + 1 ELSE most
Steps == {"idle", "waiting", "claimed", "sending"}

\* Who holds the reservation: a call, or a save that comes after one. Unsent holds one that the
\* gate gave up on, and Nobody one whose process died.
Call(p) == <<p, "call">>
Saving(p) == <<p, "save">>
Holders == {Nobody, Unsent} \cup (Procs \X {"call", "save"})
Pass(from, to) == IF row.holder = from THEN to ELSE row.holder

\* age: since the current step began.
Idle(gap, paused) == [at |-> "idle", age |-> 0, gap |-> gap, paused |-> paused]
Nothing == [on |-> FALSE, gap |-> 0, paused |-> 0]

Init ==
    /\ row = [reserved |-> 0, holder |-> Nobody, gap |-> 0, paused |-> 0]
    /\ proc = [p \in Procs |-> Idle(0, 0)]
    /\ save = [p \in Procs |-> Nothing]
    /\ since = Gap
    /\ asked = 0 /\ stored = 0
    /\ broken = {}

\* run and letNextIn in gate.ts: a link's turn comes a gap after this process's last call.
Begin(p) ==
    /\ proc[p].at = "idle" /\ proc[p].gap = 0
    /\ proc[p].paused = 0
    /\ proc' = [proc EXCEPT ![p].at = "waiting"]
    /\ UNCHANGED <<row, save, since, asked, stored, broken>>

Reserve(holder) ==
    /\ row.paused = 0 /\ row.reserved = 0 /\ row.gap = 0
    /\ row' = [row EXCEPT !.reserved = Lease, !.holder = holder]
    /\ broken' = broken \cup (IF stored > 0 THEN {"stored pause"} ELSE {})
    /\ UNCHANGED <<save, since, asked, stored>>

\* claimMoxfieldSlot in pace.ts, when the row is free.
Claim(p) ==
    /\ proc[p].at = "waiting"
    /\ Reserve(Call(p))
    /\ proc' = [proc EXCEPT ![p].at = "claimed", ![p].age = 0]

\* Postgres cancels the claim's commit, which undoes it. The call can claim again.
CancelClaim(p) == proc[p].at = "waiting" /\ UNCHANGED vars

\* A claim the gate gave up on, or one whose process died, can still reserve later.
LateClaim == Reserve(Unsent) /\ UNCHANGED proc

\* claimSlot in gate.ts ends the call: its time is up, everyone left or the row holds a pause.
Refuse(p) ==
    /\ proc[p].at = "waiting"
    /\ \E seen \in {0, row.paused} :
         proc' = [proc EXCEPT ![p] = Idle(proc[p].gap, Max(proc[p].paused, seen))]
    /\ UNCHANGED <<row, save, since, asked, stored, broken>>

\* claimBefore in gate.ts returns only a claim that came back in time, and run sends at once.
Send(p) ==
    /\ proc[p].at = "claimed"
    /\ proc[p].age <= ClaimWait
    /\ proc' = [proc EXCEPT ![p].at = "sending", ![p].age = 0]
    /\ broken' = broken
         \cup (IF since < Gap \/ \E q \in Procs : proc[q].at = "sending"
               THEN {"gap"} ELSE {})
         \cup (IF asked > 0 THEN {"pause"} ELSE {})
         \cup (IF proc[p].paused > 0 THEN {"known pause"} ELSE {})
    /\ UNCHANGED <<row, save, since, asked, stored>>

\* claimBefore stops waiting, or everyone left before the send. The call can claim again.
GiveUp(p) ==
    /\ proc[p].at = "claimed"
    /\ proc' = [proc EXCEPT ![p].at = "waiting", ![p].age = 0]
    /\ row' = [row EXCEPT !.holder = Pass(Call(p), Unsent)]
    /\ UNCHANGED <<save, since, asked, stored, broken>>

\* finishMoxfieldSlot in pace.ts. It frees the reservation only if it is still this one.
Finished(holder, gap, pause) ==
    [reserved |-> IF row.holder = holder THEN 0 ELSE row.reserved,
     holder |-> Pass(holder, Nobody),
     gap |-> Max(row.gap, gap),
     paused |-> Max(row.paused, pause)]

Finish(holder, gap, pause) ==
    /\ row' = Finished(holder, gap, pause)
    /\ broken' = broken \cup
         (IF row.holder /= holder /\ row.reserved > 0 /\ row'.reserved = 0 THEN {"lease"} ELSE {})

\* The gate's "unsent" save, whenever it comes.
GiveBack ==
    /\ Finish(Unsent, 0, 0)
    /\ UNCHANGED <<proc, save, since, asked, stored>>

\* sendDeckRequest settles within Timeout. The process remembers the pause and answers at once,
\* and only then stores them. The last call's save has nothing left to store or free by now.
Answer(p) ==
    /\ proc[p].at = "sending"
    /\ \E limited \in BOOLEAN :
         /\ proc' = [proc EXCEPT ![p] = Idle(Gap, IF limited THEN Pause ELSE proc[p].paused)]
         /\ save' = [save EXCEPT ![p] =
                [on |-> TRUE, gap |-> Gap, paused |-> IF limited THEN Pause ELSE 0]]
         /\ asked' = IF limited THEN Pause ELSE asked
    /\ row' = [row EXCEPT !.holder = Pass(Call(p), Saving(p))]
    /\ since' = 0
    /\ UNCHANGED <<stored, broken>>

\* saveUntilStored in gate.ts, whichever try succeeds. Each stores what is left.
Save(p) ==
    /\ save[p].on
    /\ Finish(Saving(p), save[p].gap, save[p].paused)
    /\ save' = [save EXCEPT ![p] = Nothing]
    /\ stored' = Max(stored, save[p].paused)
    /\ UNCHANGED <<proc, since, asked>>

\* It stops trying only once the gap, the pause and the reservation are all over.
StopSaving(p) ==
    /\ save[p].on
    /\ save[p].gap = 0 /\ save[p].paused = 0
    /\ row.holder /= Saving(p)
    /\ save' = [save EXCEPT ![p] = Nothing]
    /\ UNCHANGED <<row, proc, since, asked, stored, broken>>

BeingStored(procs) ==
    \/ row.paused >= asked
    \/ \E p \in procs : save[p].on /\ save[p].paused >= asked

\* The process stops, its request with it, and starts again with an empty gate. A pause only
\* it knew is lost.
Crash(p) ==
    /\ proc' = [proc EXCEPT ![p] = Idle(0, 0)]
    /\ save' = [save EXCEPT ![p] = Nothing]
    /\ since' = IF proc[p].at = "sending" THEN 0 ELSE since
    /\ row' = [row EXCEPT !.holder = IF @ \in {Call(p), Saving(p)} THEN Nobody ELSE @]
    /\ asked' = IF BeingStored(Procs \ {p}) THEN asked ELSE 0
    /\ UNCHANGED <<stored, broken>>

Tick ==
    /\ \A p \in Procs :
         /\ proc[p].at = "sending" => proc[p].age < Timeout
         /\ SavesInTime /\ save[p].on => row.holder = Saving(p) /\ row.reserved > 1
    /\ row' = [row EXCEPT !.reserved = Less(@), !.gap = Less(@), !.paused = Less(@),
                          !.holder = IF row.reserved <= 1 THEN Nobody ELSE @]
    /\ proc' = [p \in Procs |->
         [proc[p] EXCEPT
            !.age = CASE proc[p].at = "claimed" -> More(@, ClaimWait + 1)
                      [] proc[p].at = "sending" -> @ + 1
                      [] OTHER -> 0,
            !.gap = Less(@), !.paused = Less(@)]]
    /\ save' = [p \in Procs |-> [save[p] EXCEPT !.gap = Less(@), !.paused = Less(@)]]
    /\ since' = More(since, Gap)
    /\ asked' = Less(asked) /\ stored' = Less(stored)
    /\ UNCHANGED broken

Next == Tick \/ LateClaim \/ GiveBack \/ \E p \in Procs :
    \/ Begin(p) \/ Claim(p) \/ CancelClaim(p) \/ Refuse(p) \/ Send(p) \/ GiveUp(p)
    \/ Answer(p) \/ Save(p) \/ StopSaving(p) \/ Crash(p)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ row.reserved \in 0..Lease /\ row.gap \in 0..Gap /\ row.paused \in 0..Pause
    /\ row.holder \in Holders
    /\ \A p \in Procs : proc[p].at \in Steps
GapKept == "gap" \notin broken
OwnLease == "lease" \notin broken
PauseKept == "stored pause" \notin broken
KnownPauseKept == "known pause" \notin broken
StoredPauseKept == row.paused >= stored
PauseStored == BeingStored(Procs)
ReservationFreed == \A p \in Procs : row.holder = Saving(p) => save[p].on
EveryPauseKept == "pause" \notin broken
=============================================================================
