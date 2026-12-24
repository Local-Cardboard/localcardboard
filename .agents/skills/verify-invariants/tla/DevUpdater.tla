----------------------------- MODULE DevUpdater -----------------------------
(***************************************************************************)
(* How deploy/dev/sync.sh switches releases, from its lock to its last      *)
(* link, with a kill or a failed command at every step. Beside it, main     *)
(* moves and an operator follows docs/agents/local-dev.md.                  *)
(*                                                                         *)
(* Claims:                                                                  *)
(* - Checked: a switch that changes the drizzle folder has read a record of *)
(*   that pair and found the database at the new folder's migrations.       *)
(* - OwnDatabase: the new build starts on its own migrations, as long as    *)
(*   everything that migrates takes sync.lock. db:migrate itself takes no   *)
(*   lock (apps/api/test/counterexamples/updater-alerts.sh).                *)
(* - OneSwitchPerRecord: one record lets at most one switch finish.         *)
(* - Held: an unfinished switch always has a hold on the release.           *)
(* - LinksAgree: with nothing unfinished, `current` is the running build.   *)
(* - SwitchesFromRunning: the build kept for rollback is the one that ran.  *)
(* - ServesWhatItSays: a run that reports a release has it running.         *)
(* DevUpdater.mutants.tsv breaks each one.                                  *)
(*                                                                         *)
(* Bounds: main has Commits further commits, each with any of Commits + 1   *)
(* drizzle folders, reverts included. Folder n holds the first n            *)
(* migrations. The operator writes up to Records records, and up to Upsets  *)
(* kills, failed commands and rollbacks happen in all. The guide's rollback *)
(* is one step: its test and its exchange are two lines apart.              *)
(* Leaves out CI, the contract record (the same code as the migration       *)
(* record), skipped builds and the receipts.                                *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Commits, Records, Upsets

None == 99
Main == 0..Commits
NoRecord == [from |-> None, to |-> None, id |-> 0]

VARIABLES
    tree,      \* each commit's drizzle folder
    head,      \* main's last commit
    db,        \* the folder whose migrations the database has
    record,    \* migration-checked
    current, previous, pending, staged, failed,  \* the files in the dev folder
    running,   \* what the services run
    pc, old, api, saw, found,  \* sync.sh and its variables: the record and history it read
    upsets, written,
    finished   \* finished switches for each record

files == <<current, previous, pending, staged, failed, running>>
world == <<tree, head, db>>
locals == <<old, api, saw, found>>
counts == <<upsets, written, finished>>
vars == <<world, record, files, pc, locals, counts>>

Init ==
    /\ tree \in {f \in [Main -> Main] : f[0] = 0} /\ head = 0 /\ db = 0 /\ record = NoRecord
    /\ current = 0 /\ previous = None /\ pending = None /\ staged = None /\ failed = None
    /\ running = 0 /\ pc = "idle" /\ old = None /\ api = None /\ saw = 0 /\ found = None
    /\ upsets = 0 /\ written = 0 /\ finished = [r \in 1..Records |-> 0]

Go(from, to) == pc = from /\ pc' = to

\* Recovery comes first, then nothing to do, a hold or a new release.
Start ==
    /\ pc = "idle"
    /\ IF pending # None THEN pc' = "restore" /\ UNCHANGED locals
       ELSE /\ running = current /\ head # current /\ failed # head
            /\ pc' = "stage" /\ old' = current /\ api' = head /\ saw' = 0 /\ found' = None
    /\ UNCHANGED <<world, record, files, counts>>
\* A run that finds only `staged` left drops it first, also with nothing new to release.
DropStaged ==
    /\ pc = "idle" /\ pending = None /\ staged # None /\ staged' = None
    /\ UNCHANGED <<world, record, current, previous, pending, failed, running, pc, locals, counts>>
\* ln -sT "$release" staged. From here the guide's rollback sees a run in progress.
Stage ==
    /\ Go("stage", "hold") /\ staged' = api
    /\ UNCHANGED <<world, record, current, previous, pending, failed, running, locals, counts>>

\* The end of a run that never switched: cleanup drops the staged release.
Refuse == pc' = "idle" /\ staged' = None
          /\ UNCHANGED <<world, record, current, previous, pending, failed, running, locals, counts>>

\* matches_record migration-checked "$from $to"
Matches == record.from = tree[old] /\ record.to = tree[api]
Hold ==
    /\ pc = "hold"
    /\ IF tree[old] # tree[api] /\ ~Matches THEN Refuse
       ELSE /\ pc' = "drift" /\ saw' = IF tree[old] = tree[api] THEN 0 ELSE record.id
            /\ UNCHANGED <<world, record, files, old, api, found, counts>>

\* check_drift "$candidate", after the build
Drift ==
    /\ pc = "drift"
    /\ IF db # tree[api] THEN Refuse
       ELSE pc' = "again" /\ found' = db
            /\ UNCHANGED <<world, record, files, old, api, saw, counts>>

\* check_main and check_current once more
Again ==
    /\ pc = "again"
    /\ IF head # api \/ current # old \/ running # old THEN Refuse
       ELSE pc' = "mark" /\ UNCHANGED <<world, record, files, locals, counts>>

\* The hold, the link that marks the switch, `current` and the restart
Mark ==
    /\ Go("mark", "link") /\ failed' = api
    /\ UNCHANGED <<world, record, current, previous, pending, staged, running, locals, counts>>
Link ==
    /\ Go("link", "switch") /\ pending' = old
    /\ UNCHANGED <<world, record, current, previous, staged, failed, running, locals, counts>>
Switch ==
    /\ Go("switch", "restart") /\ current' = api
    /\ UNCHANGED <<world, record, previous, pending, staged, failed, running, locals, counts>>
Restart ==
    /\ Go("restart", "live") /\ running' = current
    /\ UNCHANGED <<world, record, current, previous, pending, staged, failed, locals, counts>>
Live == Go("live", "use") /\ UNCHANGED <<world, record, files, locals, counts>>

\* rm -f contract-checked migration-checked
Use ==
    /\ Go("use", "rotate") /\ record' = NoRecord
    /\ UNCHANGED <<world, files, locals, counts>>
\* mv -Tf pending previous. From here the switch is finished.
Rotate ==
    /\ Go("rotate", "clear") /\ previous' = pending /\ pending' = None
    /\ finished' = IF saw = 0 THEN finished ELSE [finished EXCEPT ![saw] = @ + 1]
    /\ UNCHANGED <<world, record, current, staged, failed, running, locals, upsets, written>>
Clear ==
    /\ Go("clear", "idle") /\ failed' = None /\ staged' = None
    /\ UNCHANGED <<world, record, current, previous, pending, running, locals, counts>>

\* recover, at the start of a run or from its EXIT trap
Restore ==
    /\ Go("restore", "restore2") /\ current' = pending
    /\ UNCHANGED <<world, record, previous, pending, staged, failed, running, locals, counts>>
Restore2 ==
    /\ Go("restore2", "restore3") /\ running' = current
    /\ UNCHANGED <<world, record, current, previous, pending, staged, failed, locals, counts>>
Restore3 ==
    /\ Go("restore3", "idle") /\ pending' = None /\ staged' = None
    /\ UNCHANGED <<world, record, current, previous, failed, running, locals, counts>>

\* A command fails, such as the restart or the live check, and the EXIT trap runs.
Fail ==
    /\ pc \notin {"idle", "restore", "restore2", "restore3"} /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ IF pending # None THEN pc' = "restore" /\ UNCHANGED staged ELSE pc' = "idle" /\ staged' = None
    /\ UNCHANGED <<world, record, current, previous, pending, failed, running, locals, written, finished>>
\* Nothing more runs. The services may start again from `current`, as after a reboot.
Kill ==
    /\ pc # "idle" /\ upsets < Upsets /\ upsets' = upsets + 1 /\ pc' = "idle"
    /\ running' \in {running, current}
    /\ UNCHANGED <<world, record, current, previous, pending, staged, failed, locals, written, finished>>

MainMoves == head < Commits /\ head' = head + 1
             /\ UNCHANGED <<tree, db, record, files, pc, locals, counts>>
\* The guide's Migrate block, which holds sync.lock
Migrate == pc = "idle" /\ db < tree[head] /\ db' = tree[head]
           /\ UNCHANGED <<tree, head, record, files, pc, locals, counts>>
\* The guide's Record block compares with `current` and takes no lock.
Write ==
    /\ written < Records /\ tree[current] # tree[head] /\ written' = written + 1
    /\ record' = [from |-> tree[current], to |-> tree[head], id |-> written + 1]
    /\ UNCHANGED <<world, files, pc, locals, upsets, finished>>
Withdraw == record # NoRecord /\ record' = NoRecord
            /\ UNCHANGED <<world, files, pc, locals, counts>>
\* The guide's manual rollback tests `pending` and `staged` and takes no lock.
Rollback ==
    /\ pending = None /\ staged = None /\ previous # None /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ current' = previous /\ previous' = current /\ running' = previous
    /\ UNCHANGED <<world, record, pending, staged, failed, pc, locals, written, finished>>

Next ==
    \/ Start \/ DropStaged \/ Stage \/ Hold \/ Drift \/ Again \/ Mark \/ Link \/ Switch \/ Restart \/ Live \/ Use \/ Rotate \/ Clear
    \/ Restore \/ Restore2 \/ Restore3 \/ Fail \/ Kill
    \/ MainMoves \/ Migrate \/ Write \/ Withdraw \/ Rollback
Spec == Init /\ [][Next]_vars

Checked == pc \in {"restart", "live", "use", "rotate"} /\ tree[old] # tree[api] =>
             saw # 0 /\ found = tree[api]
OwnDatabase == pc \in {"restart", "live"} => db = tree[api]
OneSwitchPerRecord == \A r \in 1..Records : finished[r] <= 1
Held == pending # None => failed # None
LinksAgree == pc = "idle" /\ pending = None => running = current
SwitchesFromRunning == pc \in {"mark", "link", "switch"} => current = old /\ running = old
ServesWhatItSays == pc = "clear" => current = api /\ running = api

=============================================================================
