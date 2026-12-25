----------------------------- MODULE DaemonPool -----------------------------
(***************************************************************************)
(* The search daemon's pool of workers: apps/api/searchd/src/serve/pool.rs *)
(*                                                                         *)
(* Claims, for every order the threads can run in:                         *)
(* - HandedOnce: a worker listed as idle has nothing handed to it, and at  *)
(*   most MaxQueue jobs are queued.                                        *)
(* - SlowCounted: the pool's count of slow jobs is right, and leaves a     *)
(*   worker free of them if there are two or more.                         *)
(* - NoIdleWait: a job is queued only while no worker is idle, or while it *)
(*   is slow and as many slow ones run as may.                             *)
(* - NoLostWake: a sleeping worker with something to do has been woken.    *)
(* - RunOnce: no job runs twice or is dropped, and only `stop` clears one. *)
(* - Liveness: every job taken runs, or is cleared by a stop, and a stop   *)
(*   ends every worker.                                                    *)
(*                                                                         *)
(* Bounds: Workers threads, Jobs submitted by the event loop's one thread, *)
(* any of them slow.                                                       *)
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
    ran,       \* how often each job was run
    slow,      \* the jobs that are slow
    slowOn,    \* `State.slow`
    uncounted  \* workers that ended a slow job and haven't taken it off `slowOn`

slows == <<slow, slowOn, uncounted>>
vars == <<queue, idle, handed, stopping, at, woken, running, next, busy, cleared, ran, slows>>

MostSlow == IF Cardinality(Workers) > 1 THEN Cardinality(Workers) - 1 ELSE 1
MayRun(j, on) == j \in slow => on < MostSlow
Slow(j) == IF j \in slow THEN 1 ELSE 0

Members(s) == {s[i] : i \in 1..Len(s)}

Init ==
    /\ queue = <<>> /\ idle = <<>> /\ handed = [w \in Workers |-> NoJob] /\ stopping = FALSE
    /\ at = [w \in Workers |-> "looking"] /\ woken = {}
    /\ running = [w \in Workers |-> NoJob]
    /\ next = 1 /\ busy = {} /\ cleared = {} /\ ran = [j \in 1..Jobs |-> 0]
    /\ slow \in SUBSET (1..Jobs) /\ slowOn = 0 /\ uncounted = {}

\* `submit`: to the worker that went idle last, or to the queue if there is none or the job is
\* slow and may not run yet
Submit ==
    /\ next <= Jobs /\ ~stopping
    /\ next' = next + 1
    /\ IF idle # <<>> /\ MayRun(next, slowOn)
       THEN LET w == idle[Len(idle)]
            IN /\ idle' = SubSeq(idle, 1, Len(idle) - 1)
               /\ handed' = [handed EXCEPT ![w] = next]
               /\ woken' = IF at[w] = "asleep" THEN woken \cup {w} ELSE woken
               /\ slowOn' = slowOn + Slow(next)
               /\ UNCHANGED <<queue, busy>>
       ELSE /\ IF Len(queue) >= MaxQueue
               THEN busy' = busy \cup {next} /\ queue' = queue
               ELSE queue' = Append(queue, next) /\ busy' = busy
            /\ UNCHANGED <<idle, handed, woken, slowOn>>
    /\ UNCHANGED <<stopping, at, running, cleared, ran, slow, uncounted>>

\* `run`, from taking the lock until it lets it go to work, to sleep or for good. It first takes
\* a slow job it ended off the count, then the job that has waited longest and may run.
Look(w) ==
    /\ at[w] = "looking"
    /\ LET on == IF w \in uncounted THEN slowOn - 1 ELSE slowOn
           may == {i \in 1..Len(queue) : MayRun(queue[i], on)}
           first == CHOOSE i \in may : \A other \in may : i <= other
           job == IF handed[w] # NoJob THEN handed[w]
                  ELSE IF may # {} THEN queue[first] ELSE NoJob
       IN /\ uncounted' = uncounted \ {w}
          /\ slowOn' = IF handed[w] = NoJob /\ job # NoJob THEN on + Slow(job) ELSE on
          /\ IF job # NoJob
             THEN /\ at' = [at EXCEPT ![w] = "working"]
                  /\ running' = [running EXCEPT ![w] = job]
                  /\ handed' = [handed EXCEPT ![w] = NoJob]
                  /\ queue' = IF handed[w] # NoJob THEN queue
                              ELSE SubSeq(queue, 1, first - 1) \o SubSeq(queue, first + 1, Len(queue))
                  /\ UNCHANGED <<idle, woken>>
             ELSE /\ IF stopping
                     THEN at' = [at EXCEPT ![w] = "ended"] /\ idle' = idle
                     ELSE at' = [at EXCEPT ![w] = "asleep"] /\ idle' = Append(idle, w)
                  /\ UNCHANGED <<running, handed, queue, woken>>
    /\ UNCHANGED <<stopping, next, busy, cleared, ran, slow>>

Finish(w) ==
    /\ at[w] = "working"
    /\ at' = [at EXCEPT ![w] = "looking"]
    /\ ran' = [ran EXCEPT ![running[w]] = @ + 1]
    /\ running' = [running EXCEPT ![w] = NoJob]
    /\ uncounted' = IF running[w] \in slow THEN uncounted \cup {w} ELSE uncounted
    /\ UNCHANGED <<queue, idle, handed, stopping, woken, next, busy, cleared, slow, slowOn>>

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
    /\ UNCHANGED <<queue, handed, stopping, running, next, busy, cleared, ran, slows>>

WakeNotified(w) == w \in woken /\ Wake(w)

\* `stop` takes the pool, so nothing is submitted after it.
Stop ==
    /\ ~stopping
    /\ stopping' = TRUE
    /\ cleared' = cleared \cup Members(queue) /\ queue' = <<>>
    /\ woken' = {w \in Workers : at[w] = "asleep"}
    /\ UNCHANGED <<idle, handed, at, running, next, busy, ran, slows>>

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
    /\ Len(queue) <= MaxQueue

SlowCounted ==
    /\ slowOn = Cardinality({w \in Workers : {handed[w], running[w]} \cap slow # {}})
                + Cardinality(uncounted)
    /\ slowOn <= MostSlow

NoIdleWait ==
    idle # <<>> => \A j \in Members(queue) : j \in slow /\ slowOn = MostSlow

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
