--------------------------- MODULE SnapshotBuild ---------------------------
(***************************************************************************)
(* How a snapshot build shares its queries among connections:              *)
(* apps/api/searchd/src/builder/mod.rs (`build`) and queue.rs (`Queue`,    *)
(* `Work::run`).                                                           *)
(*                                                                         *)
(* Claims, for every order the threads can run in:                         *)
(* - EveryTaskOnce: a build that goes on to write its file holds the       *)
(*   result of every task, each one once.                                  *)
(* - Liveness: a build ends, whatever fails.                               *)
(*                                                                         *)
(* Bounds: Workers connections beside the one that reads printings, and    *)
(* Tasks tasks. Any query or thread can fail at any point. `stop` is read  *)
(* without ordering, so a worker may miss that it is set. Leaves out       *)
(* --jobs 1, where the one connection runs every task in turn.             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Workers, Tasks

VARIABLES
    next, stop,  \* `Queue`
    at,          \* where each worker is
    task,        \* the task it took
    done,        \* the tasks it holds results of, by how many
    gathered,    \* the results in `Gathered`, by how many
    printings,   \* "reading", "read" or "failed"
    result       \* of the build: "none", "ok" or "failed"

vars == <<next, stop, at, task, done, gathered, printings, result>>

T == 1..Tasks
None == [t \in T |-> 0]

Init ==
    /\ next = 1 /\ stop = FALSE
    /\ at = [w \in Workers |-> "connecting"] /\ task = [w \in Workers |-> 0]
    /\ done = [w \in Workers |-> None] /\ gathered = None
    /\ printings = "reading" /\ result = "none"

Go(w, place) == at' = [at EXCEPT ![w] = place]

Connect(w) ==
    /\ at[w] = "connecting"
    /\ Go(w, "looking")
    /\ UNCHANGED <<next, stop, task, done, gathered, printings, result>>

\* `Queue::take`, in two steps: the flag, then `fetch_add`
Look(w) ==
    /\ at[w] = "looking"
    /\ \E seen \in {FALSE, stop} : Go(w, IF seen THEN "adding" ELSE "claiming")
    /\ UNCHANGED <<next, stop, task, done, gathered, printings, result>>

Claim(w) ==
    /\ at[w] = "claiming"
    /\ next' = next + 1
    /\ task' = [task EXCEPT ![w] = next]
    /\ Go(w, IF next \in T THEN "running" ELSE "adding")
    /\ UNCHANGED <<stop, done, gathered, printings, result>>

Run(w) ==
    /\ at[w] = "running"
    /\ done' = [done EXCEPT ![w][task[w]] = @ + 1]
    /\ Go(w, "looking")
    /\ UNCHANGED <<next, stop, task, gathered, printings, result>>

Add(w) ==
    /\ at[w] = "adding"
    /\ gathered' = [t \in T |-> gathered[t] + done[w][t]]
    /\ Go(w, "ended")
    /\ UNCHANGED <<next, stop, task, done, printings, result>>

\* A query or the commit fails.
Fail(w) ==
    /\ at[w] \in {"connecting", "running", "adding"}
    /\ stop' = TRUE
    /\ Go(w, "failed")
    /\ UNCHANGED <<next, task, done, gathered, printings, result>>

Panic(w) ==
    /\ at[w] \in {"connecting", "running", "adding"}
    /\ Go(w, "panicked")
    /\ UNCHANGED <<next, stop, task, done, gathered, printings, result>>

ReadPrintings ==
    /\ printings = "reading"
    /\ \/ printings' = "read" /\ stop' = stop
       \/ printings' = "failed" /\ stop' = TRUE
    /\ UNCHANGED <<next, at, task, done, gathered, result>>

\* The scope's end: every thread joined, and any error returned
Over == {"ended", "failed", "panicked"}

Join ==
    /\ result = "none" /\ printings # "reading"
    /\ \A w \in Workers : at[w] \in Over
    /\ result' = IF printings = "read" /\ \A w \in Workers : at[w] \notin {"failed", "panicked"}
                 THEN "ok" ELSE "failed"
    /\ UNCHANGED <<next, stop, at, task, done, gathered, printings>>

Step(w) == Connect(w) \/ Look(w) \/ Claim(w) \/ Run(w) \/ Add(w)

Next ==
    \/ ReadPrintings \/ Join
    \/ \E w \in Workers : Step(w) \/ Fail(w) \/ Panic(w)
    \/ result # "none" /\ UNCHANGED vars

Spec == Init /\ [][Next]_vars /\ WF_vars(ReadPrintings) /\ WF_vars(Join)
        /\ \A w \in Workers : WF_vars(Step(w))

EveryTaskOnce == result = "ok" => gathered = [t \in T |-> 1]

Liveness == <>(result # "none")

=============================================================================
