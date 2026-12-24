---------------------------- MODULE StockAlerts ----------------------------
(***************************************************************************)
(* One shop's stock alerts, from the check that records them to the        *)
(* receiver: checkStock in apps/api/src/tools/check-stock.ts, sendNext in  *)
(* send-stock-alerts.ts and the two files that replaceFile keeps. Either   *)
(* program can die at any step and starts again from the files alone.      *)
(*                                                                         *)
(* Claims, though the server's clock can be set back and a person can      *)
(* delete the shop's file or a part of it at any time:                     *)
(* - Alternates: alerts and recoveries take turns, starting with an alert  *)
(*   unless a person deleted it.                                           *)
(* - NothingSkipped: the progress holds only records that were accepted,   *)
(*   and a record is only sent once every earlier one in the file was. So  *)
(*   once none is left to send, the receiver has accepted all of them. Only*)
(*   a recovery whose alert is gone from the file is left out.             *)
(* - NothingRepeated: only the last record accepted is ever sent again,    *)
(*   which happens when the sender couldn't save that it was accepted.     *)
(* - NothingIgnored: a check that finds a change records it, unless its    *)
(*   clock is less than Interval behind the last record.                   *)
(* While the clock moves forward, also:                                    *)
(* - RecoveryWaits: a recovery is posted at least Wait - Limit after its   *)
(*   alert was last accepted.                                              *)
(* StockAlertsClock.cfg sets the clock back. StockAlertsTwo.cfg has two    *)
(* senders at once, as when someone runs the command by hand beside the    *)
(* timer. All but RecoveryWaits hold in both, if each save is whole:       *)
(* ReplaceFile.tla covers only one writer. With two senders and also a     *)
(* clock set back or a file that is cut, NothingRepeated breaks: an earlier*)
(* notice can come again, with the same alert_uid.                         *)
(*                                                                         *)
(* A record's random ID is its number here, in the order written. No claim *)
(* rests on that order: the programs only ask if two IDs are equal.        *)
(*                                                                         *)
(* Bounds: time in steps of 10 seconds up to Horizon, the clock set back up*)
(* to Backs times, the file's first or last records or all of them cut up  *)
(* to Cuts times, up to Upsets lost answers, refusals and deaths in all,   *)
(* and Senders senders. Interval stands for five minutes, but no claim     *)
(* needs its length. The wait after a failure is always the shortest one,  *)
(* 30 s, and a request can outlast the limit by as much as the clock is set*)
(* back, which only adds behaviour.                                        *)
(* Not covered: records of an older version, which have no ID, a record    *)
(* cut from the middle of the file, and the other claims with two senders  *)
(* and a clock set back or a file that is cut.                             *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Horizon, Senders, Upsets, Backs, Cuts

Interval == 2  \* CHECK_INTERVAL_MS
Limit == 1  \* ANSWER_LIMIT_MS
Wait == 3   \* waitAfter(0) and waitAfter(1)

VARIABLES
    now,
    backs,     \* times the clock was set back
    cuts,      \* times a person deleted the file or a part of it
    made,      \* records ever written
    file,      \* <slug>.jsonl
    check,     \* the check in progress: its time, what it found and what it read
    ignored,   \* a check found a change and recorded nothing, with a clock right or far behind
    progress,  \* <slug>.sent.json: sent and triedAt
    sender,    \* each sender in progress: when it started, its record and the progress it read
    accepted,  \* IDs of the records the receiver accepted, in order
    took,      \* when it accepted the last one
    early,     \* a recovery was posted too soon after its alert
    skipped,   \* a record was sent before an earlier one was accepted
    upsets

person == <<backs, cuts>>
history == <<file, made>>
receiver == <<accepted, took>>
wrong == <<early, skipped>>
vars == <<now, person, history, check, ignored, progress, sender, receiver, wrong, upsets>>

Idle == [at |-> 0]
Never == [sent |-> {}, tried |-> 0]

Init ==
    /\ now = 1 /\ backs = 0 /\ cuts = 0 /\ made = 0 /\ file = <<>> /\ check = Idle /\ ignored = FALSE
    /\ progress = Never /\ sender = [s \in 1..Senders |-> Idle] /\ accepted = <<>> /\ took = 0
    /\ early = FALSE /\ skipped = FALSE /\ upsets = 0

\* fetch gives up at the limit, so no request lasts longer.
Tick ==
    /\ now < Horizon /\ now' = now + 1
    /\ \A s \in 1..Senders : sender[s] # Idle => now - sender[s].at < Limit
    /\ UNCHANGED <<person, history, check, ignored, progress, sender, receiver, wrong, upsets>>
SetBack ==
    /\ backs < Backs /\ backs' = backs + 1 /\ now' \in 1..(now - 1)
    /\ UNCHANGED <<cuts, history, check, ignored, progress, sender, receiver, wrong, upsets>>
\* What is left can be empty or lack its first or its last records. The check can be running, and
\* then writes the whole file it read back.
Cut ==
    /\ cuts < Cuts /\ cuts' = cuts + 1
    /\ \E from \in 1..(Len(file) + 1), to \in 0..Len(file) :
         file' = SubSeq(file, from, to) /\ file' # file
    /\ UNCHANGED <<now, backs, made, check, ignored, progress, sender, receiver, wrong, upsets>>

\* The advisory lock lets one check run at a time. It reads the clock, whether the delivery has a
\* problem, which can change at any time, and the file.
CheckReads ==
    /\ check = Idle
    /\ \E open \in BOOLEAN : check' = [at |-> now, open |-> open, file |-> file]
    /\ UNCHANGED <<now, person, history, ignored, progress, sender, receiver, wrong, upsets>>
CheckWrites ==
    /\ check # Idle /\ check' = Idle
    /\ LET read == check.file
           last == IF read = <<>> THEN [event |-> "recovery", at |-> 0] ELSE read[Len(read)]
           change == (last.event = "alert") # check.open
           behind == last.at - check.at
           waits == behind > 0 /\ behind < Interval
           record == [id |-> made + 1, event |-> IF check.open THEN "alert" ELSE "recovery", at |-> check.at]
       IN /\ IF change /\ ~waits
             THEN file' = Append(read, record) /\ made' = made + 1
             ELSE UNCHANGED history
          /\ ignored' = (ignored \/ (change /\ made' = made /\ (behind <= 0 \/ behind >= Interval)))
    /\ UNCHANGED <<now, person, progress, sender, receiver, wrong, upsets>>
CheckDies ==
    /\ check # Idle /\ check' = Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ UNCHANGED <<now, person, history, ignored, progress, sender, receiver, wrong>>

Took(id) == \E n \in 1..Len(accepted) : accepted[n] = id
\* A recovery needs an alert to close, which is the record before it.
Sendable(i) == file[i].event = "alert" \/ i > 1
\* The place of the first of those that the progress doesn't hold, or 0 if it holds them all
Due(sent) == LET S == {i \in 1..Len(file) : Sendable(i) /\ file[i].id \notin sent}
             IN IF S = {} THEN 0 ELSE CHOOSE i \in S : \A j \in S : i <= j
Rested == progress.tried = 0 \/ now < progress.tried \/ now - progress.tried >= Wait

\* sendNext up to its request
SenderReads(s) ==
    /\ sender[s] = Idle /\ Due(progress.sent) # 0 /\ Rested
    /\ LET i == Due(progress.sent)
           id == file[i].id
           soon == /\ file[i].event = "recovery" /\ accepted # <<>>
                   /\ accepted[Len(accepted)] = file[i - 1].id /\ now - took < Wait - Limit
       IN /\ sender' = [sender EXCEPT ![s] =
                         [at |-> now, id |-> id, got |-> FALSE, sent |-> progress.sent]]
          /\ early' = (early \/ soon)
          /\ skipped' = (skipped \/ \E j \in 1..(i - 1) : Sendable(j) /\ ~Took(file[j].id))
    /\ UNCHANGED <<now, person, history, check, ignored, progress, receiver, upsets>>
Accept(s) ==
    /\ sender[s] # Idle /\ ~sender[s].got
    /\ sender' = [sender EXCEPT ![s].got = TRUE]
    /\ accepted' = Append(accepted, sender[s].id) /\ took' = now
    /\ UNCHANGED <<now, person, history, check, ignored, progress, wrong, upsets>>
Save(s, sent) == progress' = [sent |-> sent, tried |-> sender[s].at]
SenderSaves(s) ==
    /\ sender[s] # Idle /\ sender[s].got
    /\ Save(s, sender[s].sent \cup {sender[s].id})
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, person, history, check, ignored, receiver, wrong, upsets>>
\* Refused, or the answer was lost after the receiver took the notice
SenderSavesFailure(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ Save(s, sender[s].sent)
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, person, history, check, ignored, receiver, wrong>>
\* Also a full disk, which leaves the old progress
SenderDies(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, person, history, check, ignored, progress, receiver, wrong>>

Next ==
    \/ Tick \/ SetBack \/ Cut \/ CheckReads \/ CheckWrites \/ CheckDies
    \/ \E s \in 1..Senders : SenderReads(s) \/ Accept(s) \/ SenderSaves(s) \/ SenderSavesFailure(s) \/ SenderDies(s)

Spec == Init /\ [][Next]_vars

Short == Len(file) <= 3 /\ Len(accepted) <= 5 /\ made <= 4

Alternates ==
    /\ \A i \in 2..Len(file) : file[i].event # file[i - 1].event
    /\ file # <<>> /\ cuts = 0 => file[1].event = "alert"
NothingSkipped == ~skipped /\ \A id \in progress.sent : Took(id)
NothingRepeated ==
    \A n \in 1..Len(accepted) : \A m \in 1..(n - 1) : accepted[m] = accepted[n] => accepted[n - 1] = accepted[n]
NothingIgnored == ~ignored
RecoveryWaits == ~early

=============================================================================
