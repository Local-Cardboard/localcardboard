---------------------------- MODULE StockAlerts ----------------------------
(***************************************************************************)
(* One shop's stock alerts, from the check that records them to the         *)
(* receiver: checkStock in apps/api/src/tools/check-stock.ts, sendNext in   *)
(* send-stock-alerts.ts and the two files that replaceFile keeps. Either    *)
(* program can die at any step and starts again from the files alone.       *)
(*                                                                         *)
(* Claims while the server's clock moves forward between two checks:        *)
(* - Alternates: alerts and recoveries take turns, starting with an alert,  *)
(*   and no two records share a time, so no two incidents share an          *)
(*   alert_uid.                                                             *)
(* - NothingSkipped: a record the progress has passed was accepted.         *)
(* - InOrder: the receiver first accepts the records in the order written,  *)
(*   and once it has one it is only ever sent that one again or a later one. *)
(* - NothingIgnored: a check that finds a change records it.                *)
(* - RecoveryWaits: a recovery is posted at least Wait - Limit after its    *)
(*   alert was last accepted.                                               *)
(* StockAlertsTwo.cfg has two senders at once, as when someone runs the     *)
(* command by hand beside the timer. All but RecoveryWaits still hold, if   *)
(* each save is whole: ReplaceFile.tla covers only one writer.              *)
(*                                                                         *)
(* Bounds: time in steps of 10 seconds up to Horizon, up to Upsets lost     *)
(* answers, refusals and deaths in all, and Senders senders. The wait after *)
(* a failure is always the shortest one, 30 s, which only adds behaviour.   *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Horizon, Senders, Upsets

Limit == 1  \* ANSWER_LIMIT_MS
Wait == 3   \* waitAfter(0) and waitAfter(1)

VARIABLES
    now,
    file,      \* <slug>.jsonl
    checked,   \* when the last check read the clock
    check,     \* the check in progress: its time, what it found and what it read
    ignored,   \* a check found a change and recorded nothing
    progress,  \* <slug>.sent.json: sentThrough and triedAt
    sender,    \* each sender in progress: when it started, its record and the progress it read
    accepted,  \* records the receiver accepted, in order
    took,      \* when it accepted the last one
    early,     \* a recovery was posted too soon after its alert
    upsets

receiver == <<accepted, took>>
vars == <<now, file, checked, check, ignored, progress, sender, receiver, early, upsets>>

Idle == [at |-> 0]
Never == [through |-> 0, tried |-> 0]

Init ==
    /\ now = 1 /\ file = <<>> /\ checked = 0 /\ check = Idle /\ ignored = FALSE
    /\ progress = Never /\ sender = [s \in 1..Senders |-> Idle] /\ accepted = <<>> /\ took = 0
    /\ early = FALSE /\ upsets = 0

\* fetch gives up at the limit, so no request lasts longer.
Tick ==
    /\ now < Horizon /\ now' = now + 1
    /\ \A s \in 1..Senders : sender[s] # Idle => now - sender[s].at < Limit
    /\ UNCHANGED <<file, checked, check, ignored, progress, sender, receiver, early, upsets>>

\* The advisory lock lets one check run at a time, and each takes more than a millisecond. It
\* reads the clock, whether the delivery has a problem, which can change at any time, and the file.
Last == IF file = <<>> THEN [event |-> "recovery", at |-> 0] ELSE file[Len(file)]
CheckReads ==
    /\ check = Idle /\ now # checked
    /\ \E open \in BOOLEAN : check' = [at |-> now, open |-> open, last |-> Last]
    /\ checked' = now
    /\ UNCHANGED <<now, file, ignored, progress, sender, receiver, early, upsets>>
CheckWrites ==
    /\ check # Idle /\ check' = Idle
    /\ LET change == (check.last.event = "alert") # check.open
           older == check.last.at > check.at
       IN /\ file' = IF change /\ ~older
                     THEN Append(file, [event |-> IF check.open THEN "alert" ELSE "recovery", at |-> check.at])
                     ELSE file
          /\ ignored' = (ignored \/ (change /\ older))
    /\ UNCHANGED <<now, checked, progress, sender, receiver, early, upsets>>
CheckDies ==
    /\ check # Idle /\ check' = Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ UNCHANGED <<now, file, checked, ignored, progress, sender, receiver, early>>

Unsent(through) == {i \in 1..Len(file) : file[i].at > through}
Oldest(S) == CHOOSE i \in S : \A j \in S : i <= j
Rested == progress.tried = 0 \/ now < progress.tried \/ now - progress.tried >= Wait

\* sendNext up to its request
SenderReads(s) ==
    /\ sender[s] = Idle /\ Unsent(progress.through) # {} /\ Rested
    /\ LET i == Oldest(Unsent(progress.through))
           soon == accepted # <<>> /\ accepted[Len(accepted)] < i /\ now - took < Wait - Limit
       IN /\ sender' = [sender EXCEPT ![s] =
                         [at |-> now, record |-> i, got |-> FALSE, through |-> progress.through]]
          /\ early' = (early \/ soon)
    /\ UNCHANGED <<now, file, checked, check, ignored, progress, receiver, upsets>>
Accept(s) ==
    /\ sender[s] # Idle /\ ~sender[s].got
    /\ sender' = [sender EXCEPT ![s].got = TRUE]
    /\ accepted' = Append(accepted, sender[s].record) /\ took' = now
    /\ UNCHANGED <<now, file, checked, check, ignored, progress, early, upsets>>
Save(s, through) == progress' = [through |-> through, tried |-> sender[s].at]
SenderSaves(s) ==
    /\ sender[s] # Idle /\ sender[s].got
    /\ Save(s, file[sender[s].record].at)
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, file, checked, check, ignored, receiver, early, upsets>>
\* Refused, or the answer was lost after the receiver took the notice
SenderSavesFailure(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ Save(s, sender[s].through)
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, file, checked, check, ignored, receiver, early>>
\* Also a full disk, which leaves the old progress
SenderDies(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, file, checked, check, ignored, progress, receiver, early>>

Next ==
    \/ Tick \/ CheckReads \/ CheckWrites \/ CheckDies
    \/ \E s \in 1..Senders : SenderReads(s) \/ Accept(s) \/ SenderSaves(s) \/ SenderSavesFailure(s) \/ SenderDies(s)

Spec == Init /\ [][Next]_vars

Short == Len(file) <= 3 /\ Len(accepted) <= 5

Took(i) == \E n \in 1..Len(accepted) : accepted[n] = i

Alternates ==
    \A i \in 1..Len(file) :
      /\ file[i].event = IF i % 2 = 1 THEN "alert" ELSE "recovery"
      /\ i > 1 => file[i].at > file[i - 1].at
NothingSkipped == \A i \in 1..Len(file) : file[i].at <= progress.through => Took(i)
InOrder ==
    \A n \in 1..Len(accepted) :
      /\ n > 1 => accepted[n] >= accepted[n - 1]
      /\ accepted[n] <= 1 + (IF n = 1 THEN 0 ELSE accepted[n - 1])
NothingIgnored == ~ignored
RecoveryWaits == ~early

=============================================================================
