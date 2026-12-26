--------------------------- MODULE SnapshotBuild ---------------------------
(***************************************************************************)
(* How a snapshot build shares its work among threads. All in              *)
(* apps/api/searchd/src: `build` in builder/mod.rs, `Queue` and            *)
(* `Work::run` in builder/queue.rs, then the threads that work on what was *)
(* read: `build_tags_and_names` in builder/tables.rs, `run_tasks` in       *)
(* builder/assemble.rs, `by_name_parallel` in builder/order.rs and         *)
(* `Writer::put_raw` in format.rs.                                         *)
(*                                                                         *)
(* Claims, for every order the threads can run in:                         *)
(* - EveryTaskOnce: a build that puts its file in place holds the result   *)
(*   of every queue task, each one once.                                   *)
(* - EveryPartOnce: the same for the parts of the later work.              *)
(* - Liveness: a build ends, whatever fails.                               *)
(*                                                                         *)
(* Bounds: --jobs 1 to MaxJobs, Tasks queue tasks, and up to Closures      *)
(* closures in a `run_tasks`. Any query, part, commit or spawn can fail,   *)
(* and any thread can panic, at any point where it does work. `stop` is    *)
(* read without ordering, so a thread may miss that it is set.             *)
(*                                                                         *)
(* A build runs `run_tasks` up to four times and `by_name_parallel` once,  *)
(* all with the same loop, and `put_raw` once a section. Each starts only  *)
(* after the one before succeeded, so one of each stands for them all.     *)
(*                                                                         *)
(* Leaves out:                                                             *)
(* - What a task reads: whether `build_tasks` lists every read, whether    *)
(*   the page ranges cover every printing, and the checks after the queue  *)
(*   that some results are there. The claims don't lean on those checks.   *)
(* - What the main connection does before the first thread starts.         *)
(* - Whether a failure is an error or a panic of the whole build. Neither  *)
(*   goes on to put the file in place.                                     *)
(* - The threads of `fill_parallel` in builder/index.rs and of             *)
(*   `render_rows_part` in order.rs. A build gives both one job.           *)
(* - The file's bytes, lock, syncs and leftovers: see SnapshotFile.tla.    *)
(* - A query, connection or disk write that never returns, and an abort.   *)
(***************************************************************************)
EXTENDS Integers

CONSTANTS MaxJobs, Tasks, Closures

VARIABLES
    jobs,
    next, stop,  \* `Queue`
    lock,        \* who holds the `Mutex` around `Gathered`
    gathered,    \* the results in `Gathered`, by how many
    stage,       \* whose threads run: "queue", then the later work in turn
    left,        \* the parts of this stage that no thread has taken
    made,        \* the parts of each later stage whose results are kept, by how many
    slotError,   \* a closure of `run_tasks` left an error in its slot
    at,          \* where each thread is
    task,        \* the task or part it took
    done,        \* the results it holds, by how many
    placed,      \* the new file has the snapshot's name
    result       \* of the build: "none", "ok" or "failed"

vars == <<jobs, next, stop, lock, gathered, stage, left, made, slotError, at, task, done,
          placed, result>>
queue == <<next, stop, lock, gathered>>
later == <<stage, left, made, slotError>>
build == <<jobs, placed, result>>

Main == 0
Threads == 0..(MaxJobs - 1)
Free == -1
Poisoned == -2

T == 1..Tasks
Min(S) == CHOOSE x \in S : \A y \in S : x <= y
Smaller(a, b) == IF a < b THEN a ELSE b

\* The most parts a later stage has: five in `build_tags_and_names`
Parts == 1..(IF Closures > 5 THEN Closures ELSE 5)
Nothing == [i \in T \cup Parts |-> 0]
\* No stage has a part 0, so one that never ran breaks EveryPartOnce.
NotRun == [p \in {0} |-> 0]

\* Main and `spawned` more threads, none of them started
Starting(spawned) ==
    [w \in Threads |-> IF w = Main THEN "spawning" ELSE IF w <= spawned THEN "waiting" ELSE "none"]

Init ==
    /\ jobs \in 1..MaxJobs
    /\ next = 1 /\ stop = FALSE /\ lock = Free /\ gathered = [t \in T |-> 0]
    /\ stage = "queue" /\ left = {} /\ slotError = FALSE
    /\ made = [s \in {"tables", "assemble", "write"} |-> NotRun]
    /\ at = Starting(jobs - 1)
    /\ task = [w \in Threads |-> 0] /\ done = [w \in Threads |-> Nothing]
    /\ placed = FALSE /\ result = "none"

Go(w, place) == at' = [at EXCEPT ![w] = place]
Drop(w) == done' = [done EXCEPT ![w] = Nothing] /\ task' = [task EXCEPT ![w] = 0]

\* `scope.spawn`, one thread after another. Then the main thread starts on its own share.
Spawn ==
    /\ at[Main] = "spawning"
    /\ LET waiting == {w \in Threads : at[w] = "waiting"}
       IN IF waiting # {}
          THEN Go(Min(waiting), IF stage = "queue" THEN "connecting" ELSE "taking")
          ELSE Go(Main, IF stage = "queue" THEN "looking" ELSE "taking")
    /\ UNCHANGED <<queue, later, build, task, done>>

\* The system has no thread to give, which panics. The threads before it carry on.
SpawnFails ==
    /\ at[Main] = "spawning"
    /\ \E w \in Threads : at[w] = "waiting"
    /\ at' = [w \in Threads |-> IF w = Main THEN "panicked"
                                ELSE IF at[w] = "waiting" THEN "none" ELSE at[w]]
    /\ UNCHANGED <<queue, later, build, task, done>>

(*************************** The queue of reads ****************************)

\* Connecting, and taking up the main connection's snapshot
Connect(w) ==
    /\ at[w] = "connecting"
    /\ Go(w, "looking")
    /\ UNCHANGED <<queue, later, build, task, done>>

\* What the main thread does once its own tasks are done: join the others, lock `Gathered`, add
AfterOwn == <<"joining", "locking", "adding">>
Following(place) == AfterOwn[1 + CHOOSE i \in 1..2 : AfterOwn[i] = place]

Leave(w) == Go(w, IF w = Main THEN AfterOwn[1] ELSE "committing")

\* `Queue::take`, in two steps: the flag, then `fetch_add`
Look(w) ==
    /\ at[w] = "looking"
    /\ \E seen \in {FALSE, stop} : IF seen THEN Leave(w) ELSE Go(w, "claiming")
    /\ UNCHANGED <<queue, later, build, task, done>>

Claim(w) ==
    /\ at[w] = "claiming"
    /\ next' = next + 1
    /\ IF next \in T
       THEN task' = [task EXCEPT ![w] = next] /\ Go(w, "running")
       ELSE task' = task /\ Leave(w)
    /\ UNCHANGED <<stop, lock, gathered, later, build, done>>

\* One task: a range of printings, a batch of closed terms or a table
Run(w) ==
    /\ at[w] = "running"
    /\ done' = [done EXCEPT ![w][task[w]] = @ + 1]
    /\ stop' = stop
    /\ task' = [task EXCEPT ![w] = 0]
    /\ Go(w, "looking")
    /\ UNCHANGED <<next, lock, gathered, later, build>>

Commit(w) ==
    /\ at[w] = "committing"
    /\ Go(w, "locking")
    /\ UNCHANGED <<queue, later, build, task, done>>

\* `lock().unwrap()`, which panics if a thread panicked with the lock
Lock(w) ==
    /\ at[w] = "locking" /\ lock \in {Free, Poisoned}
    /\ IF lock = Free
       THEN lock' = w /\ Go(w, IF w = Main THEN Following("locking") ELSE "adding")
       ELSE lock' = lock /\ Go(w, "panicked")
    /\ UNCHANGED <<next, stop, gathered, later, build, task, done>>

Add(w) ==
    /\ at[w] = "adding"
    /\ gathered' = [t \in T |-> gathered[t] + done[w][t]]
    /\ lock' = Free
    /\ Drop(w)
    /\ Go(w, IF w = Main THEN "between" ELSE "ended")
    /\ UNCHANGED <<next, stop, later, build>>

(************************ The threads after the queue ***********************)

\* The stage's threads each take whichever part is next, as `run_tasks` and `by_name_parallel` do.
Shared == stage = "assemble"

Alone == \A w \in Threads \ {Main} : at[w] = "none"

\* The parts a thread may take. In `build_tags_and_names`, 1 interns the names, 2 and 3 are the
\* two kinds of taggings, 4 the words and 5 the name keys. In `put_raw`, 1 writes the section
\* and each other part is the checksum of a chunk of it.
Share(w) ==
    IF Shared \/ Alone THEN Parts
    ELSE IF stage = "write" THEN {w + 1}
    ELSE CASE w = Main -> {1}
           [] w = 1 -> IF jobs = 2 THEN {2, 3, 4, 5} ELSE IF jobs = 3 THEN {2, 3} ELSE {2}
           [] w = 2 -> IF jobs = 3 THEN {4, 5} ELSE {3}
           [] w = 3 -> {4, 5}

\* Taking the next closure holds the queue's lock only that long, and nothing there can fail.
Take(w) ==
    /\ at[w] = "taking"
    /\ LET mine == left \cap Share(w)
       IN IF mine = {}
          THEN left' = left /\ task' = task /\ Go(w, IF w = Main THEN "joining" ELSE "ended")
          ELSE /\ task' = [task EXCEPT ![w] = Min(mine)]
               /\ left' = left \ {Min(mine)}
               /\ Go(w, "making")
    /\ UNCHANGED <<queue, stage, made, slotError, build, done>>

\* A closure of `run_tasks` puts its result in a slot. In the other stages a thread
\* returns its results when it ends.
Make(w) ==
    /\ at[w] = "making"
    /\ IF Shared
       THEN made' = [made EXCEPT ![stage][task[w]] = @ + 1] /\ done' = done
       ELSE done' = [done EXCEPT ![w][task[w]] = @ + 1] /\ made' = made
    /\ task' = [task EXCEPT ![w] = 0]
    /\ Go(w, "taking")
    /\ UNCHANGED <<queue, stage, left, slotError, build>>

(********************************* Failures ********************************)

\* A query, the commit or a part fails. An error in a slot waits there for the main thread, and
\* the thread takes its next closure.
Fail(w) ==
    /\ at[w] \in {"connecting", "running", "committing", "making"}
    /\ stop' = (stop \/ stage = "queue")
    /\ slotError' = (slotError \/ Shared)
    /\ IF Shared
       THEN Go(w, "taking") /\ done' = done /\ task' = [task EXCEPT ![w] = 0]
       ELSE Go(w, "failed") /\ Drop(w)
    /\ UNCHANGED <<next, lock, gathered, stage, left, made, build>>

\* Nobody sets `stop` for a panic, so the other threads finish the queue.
Panic(w) ==
    /\ at[w] \in {"connecting", "running", "committing", "adding", "making"}
    /\ lock' = IF lock = w THEN Poisoned ELSE lock
    /\ Go(w, "panicked") /\ Drop(w)
    /\ UNCHANGED <<next, stop, gathered, later, build>>

(***************************** The main thread *****************************)

RECURSIVE Held(_, _)
Held(p, threads) ==
    IF threads = {} THEN 0
    ELSE done[Min(threads)][p] + Held(p, threads \ {Min(threads)})

Over == {"none", "ended", "failed", "panicked"}

\* The joins and the scope's end. Both only wait, and the scope waits for every thread even when
\* the main thread returned early or panicked, so they are one step.
Join ==
    /\ result = "none"
    /\ at[Main] \in {"joining", "failed", "panicked"}
    /\ \A w \in Threads \ {Main} : at[w] \in Over
    /\ IF ~slotError /\ \A w \in Threads : at[w] \notin {"failed", "panicked"}
       THEN /\ result' = result
            /\ IF stage = "queue"
               THEN Go(Main, Following("joining")) /\ made' = made
               ELSE /\ made' = [made EXCEPT ![stage] = [p \in DOMAIN @ |->
                         @[p] + Held(p, Threads)]]
                    /\ Go(Main, "between")
       ELSE result' = "failed" /\ Go(Main, "stopped") /\ made' = made
    /\ UNCHANGED <<queue, stage, left, slotError, jobs, placed, task, done>>

Begin(name, parts, spawned) ==
    /\ stage' = name
    /\ left' = 1..parts
    /\ made' = [made EXCEPT ![name] = [p \in 1..parts |-> 0]]
    /\ at' = Starting(spawned)
    /\ done' = [w \in Threads |-> Nothing]
    /\ UNCHANGED <<queue, slotError, build, task>>

BeginTables ==
    /\ at[Main] = "between" /\ stage = "queue"
    /\ Begin("tables", 5, Smaller(jobs - 1, 3))

BeginAssemble ==
    /\ at[Main] = "between" /\ stage = "tables"
    /\ \E closures \in 0..Closures :
         Begin("assemble", closures, IF closures = 0 THEN 0 ELSE Smaller(jobs, closures) - 1)

\* A small section, or one job, has its checksum made by the main thread.
BeginWrite ==
    /\ at[Main] = "between" /\ stage = "assemble"
    /\ \E chunks \in 0..(jobs - 1) :
         Begin("write", IF chunks = 0 THEN 2 ELSE chunks + 1, chunks)

\* The rename
Place ==
    /\ at[Main] = "between" /\ stage = "write"
    /\ placed' = TRUE
    /\ Go(Main, "placed")
    /\ UNCHANGED <<queue, later, jobs, result, task, done>>

SyncFolder ==
    /\ at[Main] = "placed"
    /\ result' = "ok" /\ Go(Main, "stopped")
    /\ UNCHANGED <<queue, later, jobs, placed, task, done>>

\* What the main thread does alone fails: its commit, putting results together or the file
MainFails ==
    /\ at[Main] \in {"between", "placed"}
    /\ result' = "failed" /\ Go(Main, "stopped")
    /\ UNCHANGED <<queue, later, jobs, placed, task, done>>

Step(w) ==
    \/ Connect(w) \/ Look(w) \/ Claim(w) \/ Run(w) \/ Commit(w) \/ Lock(w) \/ Add(w)
    \/ Take(w) \/ Make(w)

MainStep ==
    Spawn \/ Join \/ BeginTables \/ BeginAssemble \/ BeginWrite \/ Place \/ SyncFolder

Next ==
    \/ MainStep \/ SpawnFails \/ MainFails
    \/ \E w \in Threads : Step(w) \/ Fail(w) \/ Panic(w)

Spec == Init /\ [][Next]_vars /\ WF_vars(MainStep) /\ \A w \in Threads : WF_vars(Step(w))

InPlace == placed \/ result = "ok"

EveryTaskOnce == InPlace => gathered = [t \in T |-> 1]

EveryPartOnce == InPlace => \A s \in DOMAIN made : made[s] = [p \in DOMAIN made[s] \ {0} |-> 1]

Liveness == <>(result # "none")

=============================================================================
