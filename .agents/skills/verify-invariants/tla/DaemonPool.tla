----------------------------- MODULE DaemonPool -----------------------------
(***************************************************************************)
(* The search daemon's pool of workers: apps/api/searchd/src/serve/pool.rs *)
(*                                                                         *)
(* Claims, for every order the threads can run in:                         *)
(* - HandedOnce: a worker listed as idle has nothing handed to it, and a   *)
(*   job is queued only while no worker is idle, up to MaxQueue of them.   *)
(* - NoLostWake: a sleeping worker with something to do has been woken.    *)
(* - RunOnce: no job runs twice or is dropped, and only `stop` clears one. *)
(* - Liveness: every job taken runs, or is cleared by a stop, and a stop   *)
(*   ends every worker.                                                    *)
(*                                                                         *)
(* Bounds: Workers threads, Jobs submitted by the event loop's one thread. *)
(* Each action is one critical section, or the time between two. A job     *)
(* that panics ends like any other (catch_unwind).                         *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Workers, Jobs, MaxQueue

NoJob == 0

VARIABLES
    queue, idle, handed, stopping,  \* `State`
    at,        \* where each worker's thread is: "looking", "asleep", "working" or "ended"
    woken,     \* workers whose condition variable was notified while they slept
    running,   \* the job each worker runs
    next,      \* the next job to submit
    busy,      \* jobs refused
    cleared,   \* jobs a stop took from the queue
    ran        \* how often each job was run

vars == <<queue, idle, handed, stopping, at, woken, running, next, busy, cleared, ran>>

Members(s) == {s[i] : i \in 1..Len(s)}

Init ==
    /\ queue = <<>> /\ idle = <<>> /\ handed = [w \in Workers |-> NoJob] /\ stopping = FALSE
    /\ at = [w \in Workers |-> "looking"] /\ woken = {}
    /\ running = [w \in Workers |-> NoJob]
    /\ next = 1 /\ busy = {} /\ cleared = {} /\ ran = [j \in 1..Jobs |-> 0]

\* `submit`: to the worker that went idle last, or to the queue
Submit ==
    /\ next <= Jobs /\ ~stopping
    /\ next' = next + 1
    /\ IF idle # <<>>
       THEN LET w == idle[Len(idle)]
            IN /\ idle' = SubSeq(idle, 1, Len(idle) - 1)
               /\ handed' = [handed EXCEPT ![w] = next]
               /\ woken' = IF at[w] = "asleep" THEN woken \cup {w} ELSE woken
               /\ UNCHANGED <<queue, busy>>
       ELSE /\ IF Len(queue) >= MaxQueue
               THEN busy' = busy \cup {next} /\ queue' = queue
               ELSE queue' = Append(queue, next) /\ busy' = busy
            /\ UNCHANGED <<idle, handed, woken>>
    /\ UNCHANGED <<stopping, at, running, cleared, ran>>

\* `run`, from taking the lock until it lets it go to work, to sleep or for good
Look(w) ==
    /\ at[w] = "looking"
    /\ LET job == IF handed[w] # NoJob THEN handed[w]
                  ELSE IF queue # <<>> THEN Head(queue) ELSE NoJob
       IN IF job # NoJob
          THEN /\ at' = [at EXCEPT ![w] = "working"]
               /\ running' = [running EXCEPT ![w] = job]
               /\ handed' = [handed EXCEPT ![w] = NoJob]
               /\ queue' = IF handed[w] # NoJob THEN queue ELSE Tail(queue)
               /\ UNCHANGED <<idle, woken>>
          ELSE /\ IF stopping
                  THEN at' = [at EXCEPT ![w] = "ended"] /\ idle' = idle
                  ELSE at' = [at EXCEPT ![w] = "asleep"] /\ idle' = Append(idle, w)
               /\ UNCHANGED <<running, handed, queue, woken>>
    /\ UNCHANGED <<stopping, next, busy, cleared, ran>>

Finish(w) ==
    /\ at[w] = "working"
    /\ at' = [at EXCEPT ![w] = "looking"]
    /\ ran' = [ran EXCEPT ![running[w]] = @ + 1]
    /\ running' = [running EXCEPT ![w] = NoJob]
    /\ UNCHANGED <<queue, idle, handed, stopping, woken, next, busy, cleared>>

\* A sleeping worker looks at its condition again, notified or not, and sleeps on if it has
\* nothing to do. Otherwise it leaves `idle` and looks for the job.
MustWake(w) == handed[w] # NoJob \/ stopping

Wake(w) ==
    /\ at[w] = "asleep"
    /\ woken' = woken \ {w}
    /\ IF MustWake(w)
       THEN /\ at' = [at EXCEPT ![w] = "looking"]
            /\ idle' = SelectSeq(idle, LAMBDA other : other # w)
       ELSE UNCHANGED <<at, idle>>
    /\ UNCHANGED <<queue, handed, stopping, running, next, busy, cleared, ran>>

WakeNotified(w) == w \in woken /\ Wake(w)

\* `stop` takes the pool, so nothing is submitted after it.
Stop ==
    /\ ~stopping
    /\ stopping' = TRUE
    /\ cleared' = cleared \cup Members(queue) /\ queue' = <<>>
    /\ woken' = {w \in Workers : at[w] = "asleep"}
    /\ UNCHANGED <<idle, handed, at, running, next, busy, ran>>

Ended == \A w \in Workers : at[w] = "ended"

Next ==
    \/ Submit \/ Stop
    \/ \E w \in Workers : Look(w) \/ Finish(w) \/ Wake(w)
    \/ Ended /\ UNCHANGED vars

\* A thread runs on, but only a notified worker is sure to wake.
Spec == Init /\ [][Next]_vars
        /\ \A w \in Workers :
             WF_vars(Look(w)) /\ WF_vars(Finish(w)) /\ WF_vars(WakeNotified(w))

HandedOnce ==
    /\ \A w \in Members(idle) : handed[w] = NoJob /\ at[w] = "asleep"
    /\ Cardinality(Members(idle)) = Len(idle)
    /\ queue # <<>> => idle = <<>>
    /\ Len(queue) <= MaxQueue

NoLostWake == \A w \in Workers : at[w] = "asleep" /\ MustWake(w) => w \in woken

\* Where each job submitted so far is
Places(j) ==
    ran[j] + (IF j \in busy THEN 1 ELSE 0) + (IF j \in cleared THEN 1 ELSE 0)
    + Cardinality({i \in 1..Len(queue) : queue[i] = j})
    + Cardinality({w \in Workers : handed[w] = j})
    + Cardinality({w \in Workers : running[w] = j})

RunOnce == \A j \in 1..Jobs : Places(j) = IF j < next THEN 1 ELSE 0

Liveness ==
    /\ \A j \in 1..Jobs : j < next ~> (ran[j] = 1 \/ j \in busy \cup cleared)
    /\ stopping ~> Ended

=============================================================================
