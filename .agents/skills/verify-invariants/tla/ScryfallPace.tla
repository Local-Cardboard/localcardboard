---------------------------- MODULE ScryfallPace ----------------------------
(* The folder of turn and pause files that spaces requests to Scryfall.

   Claims, for processes sharing one folder and one monotonic clock:
   - Any two requests start more than Gap apart, if no process stops for longer than Slack
     between its last look at the clock and its request (Paced).
   - A request whose last look at the folder started after a pause file was written starts
     after that pause ends (PausesHold).

   Bounds: ScryfallPace.cfg has two processes for two turns and a 429, with a turn's parts
   in the code's order of size: window 1, slack 2, gap 3. The other two swap that order
   (slack 1, window 2, gap 2), as smaller turns let TLC go further: ScryfallPaceLong.cfg
   has the same for three turns, and ScryfallPaceThree.cfg three processes for two turns
   and no 429. A request may ask for up to two turns. Time moves in whole units, with a
   longest pause of 4. A process may stop for any time between any two steps, except where
   Slack limits it, and may be killed at any step and started again. Each request may get
   a 429, up to MaxPauses. At the start the folder may hold the first two turns' files and
   a pause from before a restart, whose clock was far ahead.

   Stands for createScryfallPace (apps/api/src/lib/http-client/scryfall-pace.ts) and the
   pause that apps/api/src/lib/http-client/index.ts writes after a 429. *)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS Processes, Gap, Window, Slack, LongestPause, Lengths, MaxPauses, MaxSpan, End

(* TURN_MS = SCRYFALL_GAP_MS + SEND_WINDOW_MS + CLOCK_SLACK_MS *)
Turn == Gap + Window + Slack

VARIABLES
  now,      \* the machine's monotonic clock
  turns,    \* the turns that have a file
  pauses,   \* the ends of the pauses that have a file
  latest,   \* the latest end of a pause ever written, though its file may be gone
  written,  \* how many pauses were written
  last,     \* when the last request started, or -1
  tooClose, \* whether two requests started within Gap of each other
  early,    \* whether a request started before a pause it could see had ended
  at        \* each process's step and what it remembers

vars == <<now, turns, pauses, latest, written, last, tooClose, early, at>>

Fresh == [step |-> "read", again |-> FALSE, span |-> 1, first |-> 0, made |-> 0,
          seenTurns |-> {}, seenPauses |-> {}, known |-> 0, until |-> 0, clock |-> 0]

Max(set) == CHOOSE x \in set : \A y \in set : y <= x
FirstOpenTurn(time) == IF time % Turn < Window THEN time \div Turn ELSE time \div Turn + 1

(* The processes are alike, so TLC checks one of each set of states that swaps them. *)
Alike == Permutations(Processes)

(* What a mutant changes, by name. *)
ChecksPauseAfterWaking == TRUE
ChecksWindowAfterClaim == TRUE
TurnIsOver(turn, time) == time - turn * Turn >= Window
LeftOver(end, time) == end > time + LongestPause
PauseEnd(length) == now + (IF length < LongestPause THEN length ELSE LongestPause)
LastMoment(p) == (at[p].first + at[p].span - 1) * Turn + Window
ReadsClockAfterFolder == TRUE

Init ==
  /\ now = 0
  /\ turns \in SUBSET (0..1)
  /\ pauses \in {{}, {End + LongestPause + 1}}
  /\ latest = 0
  /\ written = 0
  /\ last = -1
  /\ tooClose = FALSE
  /\ early = FALSE
  /\ at = [p \in Processes |-> Fresh]

Go(p, changes) == at' = [at EXCEPT ![p] = changes]

(* readFolder: readdir. Called before a claim, and again after waking for the turn. *)
ReadFolder(p) ==
  /\ at[p].step = "read"
  /\ Go(p, [at[p] EXCEPT !.step = "clock", !.seenTurns = turns, !.seenPauses = pauses,
                         !.known = latest])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* readFolder: the clock is read after the folder, then each file seen is sorted. Only the
   look before a claim removes the files no one can use, so nothing is waited for between
   the look after waking and the request. *)
ReadClock(p) ==
  /\ at[p].step = "clock"
  /\ LET time == IF ReadsClockAfterFolder THEN now ELSE at[p].clock
         live == {end \in at[p].seenPauses : end > time /\ ~LeftOver(end, time)}
         over == {turn \in at[p].seenTurns : TurnIsOver(turn, time)}
     IN Go(p, [at[p] EXCEPT !.step = IF at[p].again THEN "after waking" ELSE "clear",
                            !.seenTurns = IF at[p].again THEN {} ELSE over, !.clock = 0,
                            !.seenPauses = IF at[p].again THEN {} ELSE @ \ live,
                            !.until = IF live = {} THEN 0 ELSE Max(live)])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* remove(done): each rm on its own, in any order. *)
Clear(p) ==
  /\ at[p].step = "clear"
  /\ \/ \E turn \in at[p].seenTurns :
          /\ turns' = turns \ {turn}
          /\ Go(p, [at[p] EXCEPT !.seenTurns = @ \ {turn}])
          /\ UNCHANGED pauses
     \/ \E end \in at[p].seenPauses :
          /\ pauses' = pauses \ {end}
          /\ Go(p, [at[p] EXCEPT !.seenPauses = @ \ {end}])
          /\ UNCHANGED turns
     \/ /\ at[p].seenTurns = {} /\ at[p].seenPauses = {}
        /\ Go(p, [at[p] EXCEPT !.step = "wait out"])
        /\ UNCHANGED <<turns, pauses>>
  /\ UNCHANGED <<now, latest, written, last, tooClose, early>>

(* sleepUntil(pausedUntil), then firstOpenTurn's look at the clock. *)
WaitOut(p) ==
  /\ at[p].step = "wait out"
  /\ now >= at[p].until
  /\ Go(p, [at[p] EXCEPT !.step = "claim", !.first = FirstOpenTurn(now), !.made = 0,
                         !.until = 0, !.known = 0])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* makeEach: one file at a time, each only if it isn't there. *)
MakeFile(p) ==
  LET turn == at[p].first + at[p].made IN
  /\ at[p].step = "claim"
  /\ at[p].made < at[p].span
  /\ turn <= End \div Turn + 1
  /\ IF turn \in turns
     THEN /\ Go(p, [at[p] EXCEPT !.step = "give back", !.first = turn + 1, !.made = 0,
                                 !.seenTurns = at[p].first..(turn - 1)])
          /\ UNCHANGED turns
     ELSE /\ turns' = turns \cup {turn}
          /\ Go(p, [at[p] EXCEPT !.made = @ + 1])
  /\ UNCHANGED <<now, pauses, latest, written, last, tooClose, early>>

(* remove(files): each rm on its own. *)
GiveBack(p) ==
  /\ at[p].step \in {"give back", "start over"}
  /\ IF at[p].seenTurns = {}
     THEN /\ Go(p, [at[p] EXCEPT !.step = "claim",
                      !.first = IF at[p].step = "start over" THEN FirstOpenTurn(now) ELSE @])
          /\ UNCHANGED turns
     ELSE \E turn \in at[p].seenTurns :
          /\ turns' = turns \ {turn}
          /\ Go(p, [at[p] EXCEPT !.seenTurns = @ \ {turn}])
  /\ UNCHANGED <<now, pauses, latest, written, last, tooClose, early>>

(* claimTurns: a file made after its window closed may be one another process deleted. *)
CheckClaim(p) ==
  /\ at[p].step = "claim"
  /\ at[p].made = at[p].span
  /\ IF ~ChecksWindowAfterClaim \/ now - at[p].first * Turn < Window
     THEN Go(p, [at[p] EXCEPT !.step = "sleep", !.made = 0])
     ELSE Go(p, [at[p] EXCEPT !.step = "start over", !.made = 0,
                              !.seenTurns = at[p].first..(at[p].first + at[p].span - 1)])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* sleepUntil(first * TURN_MS), then readFolder again. *)
Wake(p) ==
  /\ at[p].step = "sleep"
  /\ now >= at[p].first * Turn
  /\ Go(p, IF ChecksPauseAfterWaking
           THEN [at[p] EXCEPT !.step = "read", !.again = TRUE,
                              !.clock = IF ReadsClockAfterFolder THEN 0 ELSE now]
           ELSE [at[p] EXCEPT !.step = "after waking", !.known = latest])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* "if ((await readFolder()).pausedUntil > now()) continue" *)
AfterWaking(p) ==
  /\ at[p].step = "after waking"
  /\ Go(p, IF at[p].until > now
           THEN [Fresh EXCEPT !.span = at[p].span]
           ELSE [at[p] EXCEPT !.step = "last look", !.again = FALSE, !.until = 0])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* The last look at the clock. Too late for the last turn it holds, it asks for one more. *)
LastLook(p) ==
  /\ at[p].step = "last look"
  /\ IF now < LastMoment(p)
     THEN Go(p, [at[p] EXCEPT !.step = "request", !.clock = now, !.first = 0])
     ELSE /\ at[p].span < MaxSpan
          /\ Go(p, [Fresh EXCEPT !.span = at[p].span + 1])
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

(* request(): the answer may be a 429, after which the client writes a pause. *)
Request(p) ==
  /\ at[p].step = "request"
  /\ last' = now
  /\ tooClose' = (tooClose \/ (last >= 0 /\ now - last <= Gap))
  /\ early' = (early \/ at[p].known > now)
  /\ \E step \in {"read", "refused"} : Go(p, [Fresh EXCEPT !.step = step])
  /\ UNCHANGED <<now, turns, pauses, latest, written>>

(* pause(ms): the clock is read, and then the file is written. *)
ReadPauseClock(p) ==
  /\ at[p].step = "refused"
  /\ written < MaxPauses
  /\ \E length \in Lengths : Go(p, [Fresh EXCEPT !.step = "pause", !.until = PauseEnd(length)])
  /\ written' = written + 1
  /\ UNCHANGED <<now, turns, pauses, latest, last, tooClose, early>>

WritePause(p) ==
  /\ at[p].step = "pause"
  /\ pauses' = pauses \cup {at[p].until}
  /\ latest' = Max({latest, at[p].until})
  /\ Go(p, Fresh)
  /\ UNCHANGED <<now, turns, written, last, tooClose, early>>

(* A process killed at any step leaves its files. The next one starts afresh. *)
Crash(p) ==
  /\ at[p] # Fresh
  /\ Go(p, Fresh)
  /\ UNCHANGED <<now, turns, pauses, latest, written, last, tooClose, early>>

Tick ==
  /\ now < End
  /\ \A p \in Processes : at[p].step = "request" => now < at[p].clock + Slack
  /\ now' = now + 1
  /\ UNCHANGED <<turns, pauses, latest, written, last, tooClose, early, at>>

Next ==
  \/ Tick
  \/ \E p \in Processes :
       \/ ReadFolder(p) \/ ReadClock(p) \/ Clear(p) \/ WaitOut(p) \/ MakeFile(p) \/ GiveBack(p)
       \/ CheckClaim(p) \/ Wake(p) \/ AfterWaking(p) \/ LastLook(p) \/ Request(p)
       \/ ReadPauseClock(p) \/ WritePause(p) \/ Crash(p)

Spec == Init /\ [][Next]_vars

Paced == ~tooClose
PausesHold == ~early
=============================================================================
