---------------------------- MODULE StockAlerts ----------------------------
(***************************************************************************)
(* One shop's stock alerts, from the check that records them to the        *)
(* receiver: checkStock in apps/api/src/tools/check-stock.ts, sendNext in  *)
(* send-stock-alerts.ts and the two files that replaceFile keeps. Either   *)
(* program can die at any step and starts again from the files alone.      *)
(*                                                                         *)
(* Claims, though the server's clock can be set back and a person can      *)
(* delete the shop's file or a part of it at any time:                     *)
(* - NothingExtra: while an alert is open, only a missed due day that has  *)
(*   no open alert of its own opens another. A recovery closes an alert    *)
(*   that was open when it was written, oldest first, and no two close     *)
(*   the same.                                                             *)
(* - NothingIgnored: after a check that finds its due day missed, that day *)
(*   has an open alert, and after one that finds another problem some      *)
(*   alert is open, unless its clock is less than Interval behind the last *)
(*   record.                                                               *)
(* - HealthyCloses: after a check that finds no problem no alert is open,  *)
(*   with the same exception.                                              *)
(* - NothingSkipped: the progress holds only records that were accepted,   *)
(*   and a record is only sent once every earlier one in the file was. So  *)
(*   once none is left to send, the receiver has accepted all of them.     *)
(*   Only a recovery whose alert is gone from the file is left out.        *)
(* - NothingRepeated: only the last record accepted is ever sent again,    *)
(*   which happens when the sender couldn't save that it was accepted.     *)
(*   With four records one case is left out: a person deletes records      *)
(*   while a check runs, the sender goes on to a later record in what is   *)
(*   left, and the check then writes the deleted ones back. A record that  *)
(*   the sender never could save, and whose ok was never accepted, can     *)
(*   then come once more after the others.                                 *)
(* - OkAfterAlert: the receiver accepts an ok only after its alert.        *)
(* - NothingLeftOpen: if nobody edited the file, every alert in it is      *)
(*   closed and none is left to send, the receiver has no alert open.      *)
(* While the clock moves forward, also:                                    *)
(* - RecoveryWaits: a recovery is posted at least Wait - Limit after its   *)
(*   own alert was last accepted.                                          *)
(* StockAlertsClock.cfg sets the clock back. StockAlertsTwo.cfg has two    *)
(* senders at once, as when someone runs the command by hand beside the    *)
(* timer. All but RecoveryWaits hold in both, if each save is whole:       *)
(* ReplaceFile.tla covers only one writer. With two senders and also a     *)
(* clock set back or a file that is cut, NothingRepeated breaks: an        *)
(* earlier notice can come again, with the same alert_uid.                 *)
(* StockAlertsDaily.cfg has the time to send two days' alerts and both     *)
(* recoveries.                                                             *)
(*                                                                         *)
(* A record's random ID is its number here, in the order written. No claim *)
(* rests on that order: the programs only ask if two IDs are equal.        *)
(*                                                                         *)
(* Bounds: two due days, and so two alerts open at once, which tells the   *)
(* latest alert from the right one. Time in steps of 10 seconds up to      *)
(* Horizon, the second day from Turn on, the clock set back up to Backs    *)
(* times, the file's first or last records or all of them cut up to Cuts   *)
(* times, up to Upsets lost answers, refusals and deaths in all, and       *)
(* Senders senders. Interval stands for five minutes, but no claim needs   *)
(* its length. The wait after a failure is always the shortest one, 30 s,  *)
(* and a request can outlast the limit by as much as the clock is set      *)
(* back, which only adds behaviour. A check that finds a delivery still    *)
(* publishing does nothing, so it isn't here.                              *)
(* Not covered: records of an older version, whose recoveries name no      *)
(* alert, a record cut from the middle of the file, and the other claims   *)
(* with two senders and a clock set back or a file that is cut.            *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Horizon, Senders, Upsets, Backs, Cuts

Interval == 2  \* CHECK_INTERVAL_MS
Limit == 1  \* ANSWER_LIMIT_MS
Wait == 3   \* waitAfter(0) and waitAfter(1)
Turn == 3   \* 6 am on the second day
Day(at) == IF at < Turn THEN 1 ELSE 2
\* A record's time. It only tells how far a clock was set back, so one that wasn't needs none, and
\* TLC has far fewer states to visit.
Stamp(at) == IF Backs = 0 THEN 0 ELSE at
Timed == Backs = 0 /\ Senders = 1  \* where RecoveryWaits is claimed

VARIABLES
    now,
    backs,     \* times the clock was set back
    cuts,      \* times a person deleted the file or a part of it
    made,      \* records ever written
    file,      \* <slug>.jsonl
    check,     \* the check in progress: its time, what it found and what it read
    ignored,   \* a check left a problem without its alert, with a clock right or far behind
    left,      \* a check found no problem and left an alert open, with such a clock
    extra,     \* a check opened an alert it shouldn't have
    confirmed, \* the records whose acceptance the sender ever saved
    unsure,    \* those that may come once more, as a check wrote back deleted records before them
    repeated,  \* the receiver took a record again after another one
    progress,  \* <slug>.sent.json: sent and triedAt
    sender,    \* each sender in progress: when it started, its record and the progress it read
    accepted,  \* what the receiver accepted, in order: each record's ID and the alert it closes, or 0
    took,      \* the alerts it accepted less than Wait - Limit ago, and when, if Timed
    early,     \* a recovery was posted too soon after its alert
    skipped,   \* a record was sent before an earlier one was accepted
    upsets

person == <<backs, cuts>>
history == <<file, made>>
receiver == <<accepted, took>>
misread == <<ignored, left, extra>>
doubt == <<confirmed, unsure, repeated>>
wrong == <<early, skipped>>
vars == <<now, person, history, check, misread, doubt, progress, sender, receiver, wrong, upsets>>

Idle == [at |-> 0]
Never == [sent |-> {}, tried |-> 0]

Init ==
    /\ now = 1 /\ backs = 0 /\ cuts = 0 /\ made = 0 /\ file = <<>> /\ check = Idle
    /\ progress = Never /\ sender = [s \in 1..Senders |-> Idle] /\ accepted = <<>> /\ took = {}
    /\ early = FALSE /\ skipped = FALSE /\ ignored = FALSE /\ left = FALSE /\ extra = FALSE
    /\ confirmed = {} /\ unsure = {} /\ repeated = FALSE /\ upsets = 0

\* fetch gives up at the limit, so no request lasts longer.
Tick ==
    /\ now < Horizon /\ now' = now + 1
    /\ \A s \in 1..Senders : sender[s] # Idle => now - sender[s].at < Limit
    /\ took' = {t \in took : now' - t.at < Wait - Limit}
    /\ UNCHANGED <<person, history, check, misread, doubt, progress, sender, accepted, wrong, upsets>>
SetBack ==
    /\ backs < Backs /\ backs' = backs + 1 /\ now' \in 1..(now - 1)
    /\ UNCHANGED <<cuts, history, check, misread, doubt, progress, sender, receiver, wrong, upsets>>
\* What is left can be empty or lack its first or its last records. The check can be running, and
\* then writes the whole file it read back.
Cut ==
    /\ cuts < Cuts /\ cuts' = cuts + 1
    /\ \E from \in 1..(Len(file) + 1), to \in 0..Len(file) :
         file' = SubSeq(file, from, to) /\ file' # file
    /\ UNCHANGED <<now, backs, made, check, misread, doubt, progress, sender, receiver, wrong, upsets>>

Took(id) == \E n \in 1..Len(accepted) : accepted[n].id = id

\* The alerts of a file that none of its recoveries closes, oldest first
Open(f) == SelectSeq(f, LAMBDA r : r.event = "alert" /\ ~\E j \in 1..Len(f) : f[j].closes = r.id)

\* The advisory lock lets one check run at a time. It reads the clock, the delivery and the file.
\* The delivery can change at any time: it has no problem, its due day is missed, whatever else is
\* wrong with it, or it has only another problem.
CheckReads ==
    /\ check = Idle
    /\ \E found \in {"none", "missed", "other"} : check' =
         [at |-> now, found |-> found, file |-> file, displaced |-> FALSE]
    /\ UNCHANGED <<now, person, history, misread, doubt, progress, sender, receiver, wrong, upsets>>
\* All of a check's records go into the file in one save.
CheckWrites ==
    /\ check # Idle /\ check' = Idle
    /\ LET read == check.file
           day == Day(check.at)
           open == Open(read)
           behind == IF read = <<>> THEN 0 ELSE read[Len(read)].at - Stamp(check.at)
           waits == behind > 0 /\ behind < Interval
           covered == \E n \in 1..Len(open) : open[n].due = day
           opens == open = <<>> \/ (check.found = "missed" /\ ~covered)
           alert == [id |-> made + 1, event |-> "alert", at |-> Stamp(check.at), due |-> day, closes |-> 0]
           recoveries == [n \in 1..Len(open) |->
             [id |-> made + n, event |-> "recovery", at |-> Stamp(check.at), due |-> 0,
              closes |-> open[n].id]]
           added == IF waits THEN <<>>
                    ELSE IF check.found = "none" THEN recoveries
                    ELSE IF opens THEN <<alert>> ELSE <<>>
           then == Open(read \o added)
          \* A recovery that closes none of the alerts open then, or one before its turn
          astray == \E n \in 1..Len(added) : added[n].event = "recovery" /\
            ~\E m \in 1..Len(open) : open[m].id = added[n].closes /\
              \A k \in 1..(n - 1) : \E j \in 1..(m - 1) : open[j].id = added[k].closes
           counts == behind <= 0 \/ behind >= Interval
           settled == IF check.found = "missed"
                      THEN \E n \in 1..Len(then) : then[n].due = day
                      ELSE then # <<>>
       IN /\ file' = IF added = <<>> THEN file ELSE read \o added
          /\ made' = made + Len(added)
          /\ ignored' = (ignored \/ (counts /\ check.found # "none" /\ ~settled))
          /\ left' = (left \/ (counts /\ check.found = "none" /\ then # <<>>))
          /\ extra' = (extra \/ astray \/ (Len(then) > Len(open) /\ open # <<>> /\ check.found # "missed"))
          /\ unsure' = IF Len(file') < 4 \/ ~check.displaced THEN unsure ELSE unsure \cup
               {file'[n].id : n \in {n \in 1..Len(read) :
                 /\ \E m \in 1..n : \A k \in 1..Len(file) : file[k].id # read[m].id
                 /\ read[n].id \notin confirmed
                 /\ Took(read[n].id) \/ \E s \in 1..Senders : sender[s] # Idle /\ sender[s].id = read[n].id
                 /\ \A k \in 1..Len(accepted) : accepted[k].closes # read[n].id}}
    /\ UNCHANGED <<now, person, confirmed, repeated, progress, sender, receiver, wrong, upsets>>
CheckDies ==
    /\ check # Idle /\ check' = Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ UNCHANGED <<now, person, history, misread, doubt, progress, sender, receiver, wrong>>

\* A recovery is sent as the ok of the alert it names, and not at all if that is gone.
Sendable(i) == file[i].event = "alert" \/ \E j \in 1..(i - 1) : file[j].id = file[i].closes
Closes(i) == file[i].closes
\* The place of the first of those that the progress doesn't hold, or 0 if it holds them all
Due(sent) == LET S == {i \in 1..Len(file) : Sendable(i) /\ file[i].id \notin sent}
             IN IF S = {} THEN 0 ELSE CHOOSE i \in S : \A j \in S : i <= j
Rested == progress.tried = 0 \/ now < progress.tried \/ now - progress.tried >= Wait

\* sendNext up to its request
SenderReads(s) ==
    /\ sender[s] = Idle /\ Due(progress.sent) # 0 /\ Rested
    /\ LET i == Due(progress.sent)
           id == file[i].id
           soon == \E t \in took : t.id = Closes(i) /\ now - t.at < Wait - Limit
       IN /\ sender' = [sender EXCEPT ![s] =
                         [at |-> now, id |-> id, closes |-> Closes(i), got |-> FALSE, sent |-> progress.sent]]
          /\ early' = (early \/ soon)
          /\ skipped' = (skipped \/ \E j \in 1..(i - 1) : Sendable(j) /\ ~Took(file[j].id))
          /\ check' = IF check # Idle /\ check.file # file /\
               (\E p \in 1..Len(check.file) : check.file[p].id = id /\
                 \E j \in 1..(p - 1) : check.file[j].id \notin confirmed /\
                   ~\E k \in 1..Len(file) : Sendable(k) /\ file[k].id = check.file[j].id)
               THEN [check EXCEPT !.displaced = TRUE] ELSE check
    /\ UNCHANGED <<now, person, history, misread, doubt, progress, receiver, upsets>>
Accept(s) ==
    /\ sender[s] # Idle /\ ~sender[s].got
    /\ sender' = [sender EXCEPT ![s].got = TRUE]
    /\ accepted' = Append(accepted, [id |-> sender[s].id, closes |-> sender[s].closes])
    /\ took' = {t \in took : t.id # sender[s].id} \cup
               (IF sender[s].closes = 0 /\ Timed THEN {[id |-> sender[s].id, at |-> now]} ELSE {})
    /\ LET id == sender[s].id
           again == Took(id) /\ accepted[Len(accepted)].id # id
       IN /\ repeated' = (repeated \/ (again /\ (id \notin unsure \/ id \in confirmed \/
               \E k \in 1..Len(accepted) : accepted[k].closes = id)))
          /\ unsure' = IF again THEN unsure \ {id} ELSE unsure
    /\ UNCHANGED <<now, person, history, check, misread, confirmed, progress, wrong, upsets>>
Save(s, sent) == progress' = [sent |-> sent, tried |-> sender[s].at]
SenderSaves(s) ==
    /\ sender[s] # Idle /\ sender[s].got
    /\ Save(s, sender[s].sent \cup {sender[s].id})
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ confirmed' = confirmed \cup {sender[s].id}
    /\ UNCHANGED <<now, person, history, check, misread, unsure, repeated, receiver, wrong, upsets>>
\* Refused, or the answer was lost after the receiver took the notice
SenderSavesFailure(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ Save(s, sender[s].sent)
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, person, history, check, misread, doubt, receiver, wrong>>
\* Also a full disk, which leaves the old progress
SenderDies(s) ==
    /\ sender[s] # Idle /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ sender' = [sender EXCEPT ![s] = Idle]
    /\ UNCHANGED <<now, person, history, check, misread, doubt, progress, receiver, wrong>>

Next ==
    \/ Tick \/ SetBack \/ Cut \/ CheckReads \/ CheckWrites \/ CheckDies
    \/ \E s \in 1..Senders : SenderReads(s) \/ Accept(s) \/ SenderSaves(s) \/ SenderSavesFailure(s) \/ SenderDies(s)

Spec == Init /\ [][Next]_vars

Short == Len(file) <= 4 /\ Len(accepted) <= 5 /\ made <= 4

NothingExtra ==
    /\ ~extra
    /\ \A i \in 1..Len(file) : file[i].event = "recovery" =>
       /\ (cuts = 0 => \E j \in 1..(i - 1) : file[j].event = "alert" /\ file[j].id = file[i].closes)
       /\ \A k \in 1..(i - 1) : file[k].event = "recovery" => file[k].closes # file[i].closes
    /\ \A i, j \in 1..Len(file) :
         i < j /\ file[i].event = "alert" /\ file[j].event = "alert" /\ file[i].due = file[j].due
           => \E k \in (i + 1)..(j - 1) : file[k].closes = file[i].id
NothingIgnored == ~ignored
HealthyCloses == ~left
NothingSkipped == ~skipped /\ \A id \in progress.sent : Took(id)
NothingRepeated == ~repeated
OkAfterAlert ==
    \A n \in 1..Len(accepted) : accepted[n].closes # 0 =>
      \E m \in 1..(n - 1) : accepted[m].id = accepted[n].closes /\ accepted[m].closes = 0
\* Worked out from what the receiver accepted alone
Groups == {n \in 1..Len(accepted) :
             accepted[n].closes = 0 /\ ~\E m \in (n + 1)..Len(accepted) : accepted[m].closes = accepted[n].id}
NothingLeftOpen == cuts = 0 /\ Open(file) = <<>> /\ Due(progress.sent) = 0 => Groups = {}
RecoveryWaits == ~early

=============================================================================
