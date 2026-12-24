----------------------------- MODULE DevUpdater -----------------------------
(***************************************************************************)
(* How deploy/dev/sync.sh switches releases, from its lock to its last      *)
(* link, with a kill or a failed command at every step. Beside it, main     *)
(* moves and an operator follows docs/agents/local-dev.md.                  *)
(*                                                                         *)
(* Claims:                                                                  *)
(* - Checked: a switch that changes the drizzle folder has read a record of *)
(*   that pair and found the database at the new folder's migrations.       *)
(* - TriedBuild: that record was written for the build kept for rollback.   *)
(* - OwnDatabase: the new build starts on its own migrations, as long as    *)
(*   everything that migrates takes sync.lock. db:migrate itself takes no   *)
(*   lock, so sync.sh reads the history last, just before the switch.       *)
(* - OneSwitchPerRecord: one record lets at most one switch finish.         *)
(* - Held: an unfinished switch always has a hold on the release.           *)
(* - NoHoldOnRunning: a hold left on the release that passed its live check *)
(*   is gone before the next update is looked at.                           *)
(* - LinksAgree: with nothing unfinished, `current` is the running build.   *)
(* - SwitchesFromRunning: the build kept for rollback is the one that ran.  *)
(* - ServesWhatItSays: a run that reports a release has it running.         *)
(* - KeepsLinked: no release goes from disk while `current`, `previous`,    *)
(*   `pending` or a service names it. Nor the staged one, until the cleanup *)
(*   that gives it up.                                                      *)
(* - NoStrays: when a cleanup ends, only `current` and `previous` are left  *)
(*   on disk, whatever earlier runs were stopped at.                        *)
(* DevUpdater.mutants.tsv breaks each one.                                  *)
(*                                                                         *)
(* Bounds: main has Commits further commits, each with any of Commits + 1   *)
(* drizzle folders, reverts included. Folder n holds the first n            *)
(* migrations. The operator writes up to Records records, and up to Upsets  *)
(* kills, failed commands and rollbacks happen in all. The guide's rollback *)
(* takes sync.lock. Here it may also run beside the script.                 *)
(* Leaves out CI, the contract record (the same code as the migration       *)
(* record), skipped builds, the receipts and the first checkout, which is   *)
(* no release and is never deleted.                                         *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Commits, Records, Upsets

None == 99
Main == 0..Commits
\* The two linked releases, the staged one and one for each upset that can leave another
Folders == 0..(Upsets + 2)
NoRecord == [from |-> None, to |-> None, build |-> None, id |-> 0]

VARIABLES
    tree,      \* each commit's drizzle folder
    head,      \* main's last commit
    db,        \* the folder whose migrations the database has
    record,    \* migration-checked, with the build it was written for
    release,   \* the commit in each release folder, None when it isn't on disk
    current, previous, pending, staged,  \* the links, each to a release folder
    failed,    \* the commit on hold
    running,   \* the release the services run
    pc, old, api, saw, found, kept,  \* sync.sh and its variables, with the record and history it read
    upsets, written,
    finished   \* finished switches for each record

files == <<release, current, previous, pending, staged, failed, running>>
world == <<tree, head, db>>
locals == <<old, api, saw, found, kept>>
counts == <<upsets, written, finished>>
vars == <<world, record, files, pc, locals, counts>>

Init ==
    /\ tree \in {f \in [Main -> Main] : f[0] = 0} /\ head = 0 /\ db = 0 /\ record = NoRecord
    /\ release = [r \in Folders |-> IF r = 0 THEN 0 ELSE None]
    /\ current = 0 /\ previous = None /\ pending = None /\ staged = None /\ failed = None
    /\ running = 0 /\ pc = "idle" /\ old = None /\ api = None /\ saw = NoRecord /\ found = None
    /\ kept = None /\ upsets = 0 /\ written = 0 /\ finished = [r \in 1..Records |-> 0]

Go(from, to) == pc = from /\ pc' = to
\* A run has ended, and the next one reads everything again.
Forget == old' = None /\ api' = None /\ saw' = NoRecord /\ found' = None /\ kept' = None
OnDisk == {r \in Folders : release[r] # None}
Folder(commit) == tree[commit]

\* Recovery and cleanup come first. Then a hold on the running release goes, and there is nothing
\* to do, a hold or a new release.
Start ==
    /\ pc = "idle"
    /\ IF pending # None THEN pc' = "restore" /\ UNCHANGED <<failed, locals>>
       ELSE IF staged # None THEN pc' = "sweep" /\ UNCHANGED <<failed, locals>>
       ELSE LET hold == IF failed = release[current] THEN None ELSE failed IN
            /\ running = current /\ release[current] # head /\ hold # head /\ failed' = hold
            /\ pc' = "stage" /\ old' = current /\ api' = head /\ UNCHANGED <<saw, found, kept>>
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, running, counts>>
\* mktemp -d, then ln -sT "$release" staged. From here the guide's rollback sees a run in
\* progress. A run stopped between the two leaves a folder that no link names.
Free == OnDisk # Folders
NewFolder == CHOOSE r \in Folders \ OnDisk : \A s \in Folders \ OnDisk : r <= s
Stage ==
    /\ pc = "stage" /\ Free /\ release' = [release EXCEPT ![NewFolder] = api]
    /\ \/ pc' = "hold" /\ staged' = NewFolder /\ UNCHANGED upsets
          /\ UNCHANGED locals
       \/ pc' = "idle" /\ staged' = staged /\ upsets < Upsets /\ upsets' = upsets + 1 /\ Forget
    /\ UNCHANGED <<world, record, current, previous, pending, failed, running, written, finished>>

\* The end of a run that never switched
Refuse == pc' = "sweep" /\ UNCHANGED <<world, record, files, locals, counts>>

\* matches_record migration-checked "$from $to"
Migrates == Folder(release[old]) # Folder(api)
Matches == record.from = Folder(release[old]) /\ record.to = Folder(api)
Hold ==
    /\ pc = "hold"
    /\ IF Migrates /\ ~Matches THEN Refuse
       ELSE /\ pc' = "drift" /\ saw' = IF Migrates THEN record ELSE NoRecord
            /\ UNCHANGED <<world, record, files, old, api, found, kept, counts>>

\* check_main and check_drift "$candidate", after the build
Drift ==
    /\ pc = "drift"
    /\ IF head # api \/ db # Folder(api) THEN Refuse
       ELSE pc' = "again" /\ found' = db
            /\ UNCHANGED <<world, record, files, old, api, saw, kept, counts>>

\* check_current once more
Again ==
    /\ pc = "again"
    /\ IF current # old \/ running # old THEN Refuse
       ELSE pc' = "mark" /\ UNCHANGED <<world, record, files, locals, counts>>

\* The hold, the link that marks the switch, `current` and the restart
Mark ==
    /\ Go("mark", "link") /\ failed' = api
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, running, locals, counts>>
Link ==
    /\ Go("link", "switch") /\ pending' = old
    /\ UNCHANGED <<world, record, release, current, previous, staged, failed, running, locals, counts>>
Switch ==
    /\ Go("switch", "restart") /\ current' = staged
    /\ UNCHANGED <<world, record, release, previous, pending, staged, failed, running, locals, counts>>
Restart ==
    /\ Go("restart", "live") /\ running' = current
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, failed, locals, counts>>
Live == Go("live", "use") /\ UNCHANGED <<world, record, files, locals, counts>>

\* rm -rf -- contract-checked migration-checked
Used == NoRecord
Use ==
    /\ Go("use", "rotate") /\ record' = Used
    /\ UNCHANGED <<world, files, locals, counts>>
\* mv -Tf pending previous. From here the switch is finished.
Rotate ==
    /\ Go("rotate", "clear") /\ previous' = pending /\ pending' = None
    /\ finished' = IF saw = NoRecord THEN finished ELSE [finished EXCEPT ![saw.id] = @ + 1]
    /\ UNCHANGED <<world, record, release, current, staged, failed, running, locals, upsets, written>>
Clear ==
    /\ Go("clear", "sweep") /\ failed' = None
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, running, locals, counts>>

\* recover, at the start of a run or from its EXIT trap
Restore ==
    /\ Go("restore", "restore2") /\ current' = pending
    /\ UNCHANGED <<world, record, release, previous, pending, staged, failed, running, locals, counts>>
Restore2 ==
    /\ Go("restore2", "restore3") /\ running' = current
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, failed, locals, counts>>
Restore3 ==
    /\ Go("restore3", "sweep") /\ pending' = None
    /\ UNCHANGED <<world, record, release, current, previous, staged, failed, running, locals, counts>>

\* The rest of cleanup. discard_release reads `current`, then `previous`, for each release folder,
\* here in any order.
Look ==
    /\ Go("sweep", "drop") /\ kept' = current
    /\ UNCHANGED <<world, record, files, old, api, saw, found, counts>>
Drop ==
    /\ pc = "drop" /\ kept' = None
    /\ LET strays == OnDisk \ {kept, previous} IN
       IF strays = {} THEN pc' = "unstage" /\ UNCHANGED release
       ELSE pc' = "sweep" /\ \E r \in strays : release' = [release EXCEPT ![r] = None]
    /\ UNCHANGED <<world, record, current, previous, pending, staged, failed, running, old, api, saw, found, counts>>
Unstage ==
    /\ Go("unstage", "idle") /\ staged' = None /\ Forget
    /\ UNCHANGED <<world, record, release, current, previous, pending, failed, running, counts>>

Cleanup == {"restore", "restore2", "restore3", "sweep", "drop", "unstage"}
\* A command fails, such as the restart or the live check, and the EXIT trap runs.
Fail ==
    /\ pc \notin {"idle", "stage"} \cup Cleanup /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ pc' = IF pending # None THEN "restore" ELSE "sweep"
    /\ UNCHANGED <<world, record, files, locals, written, finished>>
\* Nothing more runs, as when a command in the EXIT trap fails or a stop reaches it. The services
\* may start again from `current`, as after a reboot.
Kill ==
    /\ pc # "idle" /\ upsets < Upsets /\ upsets' = upsets + 1 /\ pc' = "idle"
    /\ running' \in {running, current} /\ Forget
    /\ UNCHANGED <<world, record, release, current, previous, pending, staged, failed, written, finished>>

MainMoves == head < Commits /\ head' = head + 1
             /\ UNCHANGED <<tree, db, record, files, pc, locals, counts>>
\* The guide's blocks refuse while an update is unfinished.
Settled == pending = None /\ staged = None
\* The guide's Migrate block, which holds sync.lock
Migrate == pc = "idle" /\ Settled /\ db < tree[head] /\ db' = tree[head]
           /\ UNCHANGED <<tree, head, record, files, pc, locals, counts>>
\* The guide's Record block compares with `current` under sync.lock. Here it may also run beside
\* the script.
Write ==
    /\ Settled /\ written < Records /\ Folder(release[current]) # tree[head] /\ written' = written + 1
    /\ record' = [from |-> Folder(release[current]), to |-> tree[head], build |-> current, id |-> written + 1]
    /\ UNCHANGED <<world, files, pc, locals, upsets, finished>>
Withdraw == record # NoRecord /\ record' = NoRecord
            /\ UNCHANGED <<world, files, pc, locals, counts>>
\* The guide's manual rollback, which removes the records first
Rollback ==
    /\ Settled /\ previous # None /\ upsets < Upsets /\ upsets' = upsets + 1
    /\ current' = previous /\ previous' = current /\ running' = previous /\ record' = Used
    /\ UNCHANGED <<world, release, pending, staged, failed, pc, locals, written, finished>>

Next ==
    \/ Start \/ Stage \/ Hold \/ Drift \/ Again \/ Mark \/ Link \/ Switch \/ Restart \/ Live \/ Use \/ Rotate \/ Clear
    \/ Restore \/ Restore2 \/ Restore3 \/ Look \/ Drop \/ Unstage \/ Fail \/ Kill
    \/ MainMoves \/ Migrate \/ Write \/ Withdraw \/ Rollback
Spec == Init /\ [][Next]_vars

Switched == pc \in {"restart", "live", "use", "rotate"}
Checked == Switched /\ Migrates =>
             saw.from = Folder(release[old]) /\ saw.to = Folder(api) /\ found = Folder(api)
TriedBuild == Switched /\ saw # NoRecord => saw.build = old
OwnDatabase == pc \in {"restart", "live"} => db = Folder(api)
OneSwitchPerRecord == \A r \in 1..Records : finished[r] <= 1
Held == pending # None => failed # None
NoHoldOnRunning == pc = "hold" => failed # release[old]
LinksAgree == pc = "idle" /\ pending = None => running = current
SwitchesFromRunning == pc \in {"mark", "link", "switch"} => current = old /\ running = old
ServesWhatItSays == pc = "clear" => release[current] = api /\ running = current
KeepsLinked ==
    /\ {current, previous, pending, running} \ {None} \subseteq OnDisk
    /\ staged # None /\ staged \notin OnDisk => pc \in {"idle"} \cup Cleanup
    /\ pc = "stage" => Free
NoStrays == pc = "unstage" => OnDisk \subseteq {current, previous}

=============================================================================
