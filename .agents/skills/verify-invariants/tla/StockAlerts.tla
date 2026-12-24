---------------------------- MODULE StockAlerts ----------------------------
(***************************************************************************)
(* One shop's stock alerts, from the check that records them to the         *)
(* receiver: checkStock in apps/api/src/tools/check-stock.ts, sendNext in   *)
(* send-stock-alerts.ts and the two files that replaceFile keeps. Either    *)
(* program can die at any step and starts again from the files alone.       *)
(*                                                                         *)
(* Claims, though the server's clock can be set back at any time:          *)
(* - Alternates: alerts and recoveries take turns, starting with an alert,  *)
(*   and the sender knows no two records by one time, so no two incidents   *)
(*   share an alert_uid.                                                    *)
(* - NothingSkipped: a record the progress has passed was accepted.         *)
(* - InOrder: the receiver first accepts the records in the order written,  *)
(*   and once it has one it is only ever sent that one again or a later one. *)
(* - NothingIgnored: a check that finds a change records it, unless its     *)
(*   clock is less than Interval behind the last record.                    *)
(* While the clock moves forward, also:                                     *)
(* - RecoveryWaits: a recovery is posted at least Wait - Limit after its    *)
(*   alert was last accepted.                                               *)
(* StockAlertsClock.cfg sets the clock back. StockAlertsTwo.cfg has two     *)
(* senders at once, as when someone runs the command by hand beside the     *)
(* timer. All but RecoveryWaits hold in both, if each save is whole:        *)
(* ReplaceFile.tla covers only one writer.                                  *)
(*                                                                         *)
(* Bounds: time in steps of 10 seconds up to Horizon, the clock set back up *)
(* to Backs times, up to Upsets lost answers, refusals and deaths in all,   *)
(* and Senders senders. Interval stands for five minutes, but no claim      *)
(* needs its length. The wait after a failure is always the shortest one,   *)
(* 30 s, and a request can outlast the limit by as much as the clock is set *)
(* back, which only adds behaviour.                                         *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Horizon, Senders, Upsets, Backs

Interval == 2  \* CHECK_INTERVAL_MS
Limit == 1  \* ANSWER_LIMIT_MS
Wait == 3   \* waitAfter(0) and waitAfter(1)

VARIABLES
    now,
    backs,     \* times the clock was set back
    file,      \* <slug>.jsonl
    check,     \* the check in progress: its time, what it found and what it read
    ignored,   \* a check found a change and recorded nothing, with a clock right or far behind
    progress,  \* <slug>.sent.json: sentThrough and triedAt
    sender,    \* each sender in progress: when it started, its record and the progress it read
    accepted,  \* records the receiver accepted, in order
    took,      \* when it accepted the last one
    early,     \* a recovery was posted too soon after its alert
    upsets

receiver == <<accepted, took>>
vars == <<now, backs, file, check, ignored, progress, sender, receiver, early, upsets>>

Idle == [at |-> 0]
Never == [through |-> 0, tried |-> 0]

Init ==
    /\ now = 1 /\ backs = 0 /\ file = <<>> /\ check = Idle /\ ignored = FALSE
    /\ progress = Never /\ sender = [s \in 1..Senders |-> Idle] /\ accepted = <<>> /\ took = 0
    /\ early = FALSE /\ upsets = 0

\* fetch gives up at the limit, so no request lasts longer.
Tick ==
    /\ now < Horizon /\ now' = now + 1
    /\ \A s \in 1..Senders : sender[s] # Idle => now - sender[s].at < Limit
    /\ UNCHANGED <<backs, file, check, ignored, progress, sender, receiver, early, upsets>>
SetBack ==
    /\ backs < Backs /\ backs' = backs + 1 /\ now' \in 1..(now - 1)
    /\ UNCHANGED <<file, check, ignored, progress, sender, receiver, early, upsets>>

\* The advisory lock lets one check run at a time. It reads the clock, whether the delivery has a
\* problem, which can change at any time, and the file.
Last == IF file = <<>> THEN [event |-> "recovery", at |-> 0] ELSE file[Len(file)]
CheckReads ==
    /\ check = Idle
    /\ \E open \in BOOLEAN : check' = [at |-> now, open |-> open, last |-> Last]
    /\ UNCHANGED <<now, backs, file, ignored, progress, sender, receiver, early, upsets>>
CheckWrites ==
    /\ check # Idle /\ check' = Idle
    /\ LET change == (check.last.event = "alert") # check.open
           behind == check.last.at - check.at
           waits == behind > 0 /\ behind < Interval
       IN /\ file' = IF change /\ ~waits
                     THEN Append(file, [event |-> IF check.open THEN "alert" ELSE "recovery", at |-> check.at])
                     ELSE file
          /\ ignored' = (ignored \/ (change /\ file' = file /\ (behind <= 0 \/ behind >= Interval)))
    /\ UNCHANGED <<now, backs, progress, sender, receiver, early, upsets>>
CheckDies ==
    /\ check # Idle /\ check' = Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ UNCHANGED <<now, backs, file, ignored, progress, sender, receiver, early>>

\* The time that nextNotice knows each record by. One that shares an earlier record's time counts as
\* a millisecond later. The model has two such units to a step, so that can be a third record's time.
Free(time, taken) == CHOOSE t \in time..(time + Len(taken)) :
    /\ \A i \in 1..Len(taken) : taken[i] # t
    /\ \A u \in time..(t - 1) : \E i \in 1..Len(taken) : taken[i] = u
RECURSIVE Known(_)
Known(n) == IF n = 0 THEN <<>> ELSE LET taken == Known(n - 1) IN Append(taken, Free(2 * file[n].at, taken))
Times == Known(Len(file))

\* The place of the last record sent, or 0 when none was
Place(through) == LET S == {i \in 1..Len(file) : Times[i] = through} IN IF S = {} THEN 0 ELSE CHOOSE i \in S : TRUE
Due(through) == Place(through) + 1
Rested == progress.tried = 0 \/ now < progress.tried \/ now - progress.tried >= Wait

\* sendNext up to its request
SenderReads(s) ==
    /\ sender[s] = Idle /\ Place(progress.through) < Len(file) /\ Rested
    /\ LET i == Due(progress.through)
           soon == accepted # <<>> /\ accepted[Len(accepted)] < i /\ now - took < Wait - Limit
       IN /\ sender' = [sender EXCEPT ![s] =
                         [at |-> now, record |-> i, got |-> FALSE, through |-> progress.through]]
          /\ early' = (early \/ soon)
    /\ UNCHANGED <<now, backs, file, check, ignored, progress, receiver, upsets>>
Accept(s) ==
    /\ sender[s] # Idle /\ ~sender[s].got
    /\ sender' = [sender EXCEPT ![s].got = TRUE]
    /\ accepted' = Append(accepted, sender[s].record) /\ took' = now
    /\ UNCHANGED <<now, backs, file, check, ignored, progress, early, upsets>>
Save(s, through) == progress' = [through |-> through, tried |-> sender[s].at]
SenderSaves(s) ==
    /\ sender[s] # Idle /\ sender[s].got
    /\ Save(s, Times[sender[s].record])
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, backs, file, check, ignored, receiver, early, upsets>>
\* Refused, or the answer was lost after the receiver took the notice
SenderSavesFailure(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ Save(s, sender[s].through)
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, backs, file, check, ignored, receiver, early>>
\* Also a full disk, which leaves the old progress
SenderDies(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, backs, file, check, ignored, progress, receiver, early>>

Next ==
    \/ Tick \/ SetBack \/ CheckReads \/ CheckWrites \/ CheckDies
    \/ \E s \in 1..Senders : SenderReads(s) \/ Accept(s) \/ SenderSaves(s) \/ SenderSavesFailure(s) \/ SenderDies(s)

Spec == Init /\ [][Next]_vars

Short == Len(file) <= 3 /\ Len(accepted) <= 5

Took(i) == \E n \in 1..Len(accepted) : accepted[n] = i

Alternates ==
    /\ \A i \in 1..Len(file) : file[i].event = IF i % 2 = 1 THEN "alert" ELSE "recovery"
    /\ \A i, j \in 1..Len(file) : i # j => Times[i] # Times[j]
NothingSkipped == \A i \in 1..Place(progress.through) : Took(i)
InOrder ==
    \A n \in 1..Len(accepted) :
      /\ n > 1 => accepted[n] >= accepted[n - 1]
      /\ accepted[n] <= 1 + (IF n = 1 THEN 0 ELSE accepted[n - 1])
NothingIgnored == ~ignored
RecoveryWaits == ~early

=============================================================================
