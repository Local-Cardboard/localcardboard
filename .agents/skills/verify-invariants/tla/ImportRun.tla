------------------------------ MODULE ImportRun ------------------------------
(* Import runs that overlap, fail and lose their connection at any step.

   Claims:
   - At most one run of a source is between its date check and the end of its transaction,
     and the session that saves holds the source's lock (OneAtATime, SaverHoldsLock).
   - Only a forced run puts an older file over a newer one (OnlyForceGoesBack).
   - A run reports a save if and only if its row and data committed. It reports a failure
     with no warning only if they never will (OutcomeIsTrue).
   - A run that didn't commit leaves the tables as they were (StoredIsCommitted).
   - A search revision includes every change that asked for a smaller one, and so does a
     snapshot built after reading that revision (RevisionsInOrder, SnapshotIsWhole).
   - The runs never all wait for each other (NeverStuck).

   Bounds: ImportRun.cfg has two runs of one source, ImportRunThree.cfg three, and
   ImportRunOther.cfg two of one source and one of another. Each run's file is from either of two days,
   and each may be forced. Every run may stop at any step, by its own error or a lost
   connection. The backend it leaves behind goes on by itself, and its commit may
   succeed or fail.

   Stands for runImport, recordSearchChange and logRun (apps/api/src/db/import-run.ts)
   and the revision read in apps/api/src/db/publish-search.ts. The sessions are Postgres
   backends reached directly. A pooler that shares them between clients is outside it. *)
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS Runs, OneSource, NoOne

VARIABLES
  date,       \* the day of the file each run finds
  force,      \* whether each run was given --force
  pc,         \* where each run is
  backend,    \* the Postgres session of each run: "none", "idle", "open", "committing",
              \* "committed", "aborted" or "gone"
  asked,      \* whether COMMIT was sent, which is when the code's `pending` is set
  lock,       \* the source's advisory lock: the run holding it and by which session
  rows,       \* the runs whose row and data are committed, in import_run
  stored,     \* the run whose data each source's tables hold, committed
  saves,      \* what each run's row says: "succeeded" or "unchanged"
  revLock,    \* the run whose transaction holds search_publication's row
  revision,   \* its committed revision
  rev,        \* the revision each run's transaction took, or 0
  answer,     \* what each run reported
  published   \* the publisher's step, the revision it read and the rows its build saw

vars == <<date, force, pc, backend, asked, lock, rows, stored, saves, revLock, revision, rev,
          answer, published>>

Source(r) == IF r \in OneSource THEN "one" ELSE "other"
Sources == {Source(r) : r \in Runs}
(* Runs of one source are alike. A run of another source is not, so this isn't Permutations(Runs). *)
Alike == Permutations(OneSource)
Free == [run |-> NoOne, session |-> "none"]
Held(r, session) == [run |-> r, session |-> session]

(* What each wait in the code waits for, by name, so a mutant can take one away. *)
LockIsFree(r) == lock[Source(r)] = Free
FirstSessionLetGo(r) == lock[Source(r)] = Free
RevisionRowIsFree == revLock = NoOne
ReadsRevisionFirst == TRUE
KeepsLockToCommit == TRUE

Init ==
  /\ date \in [Runs -> 1..2]
  /\ force \in [Runs -> BOOLEAN]
  /\ pc = [r \in Runs |-> "start"]
  /\ backend = [r \in Runs |-> "none"]
  /\ asked = [r \in Runs |-> FALSE]
  /\ lock = [s \in Sources |-> Free]
  /\ rows = {}
  /\ stored = [s \in Sources |-> NoOne]
  /\ saves = [r \in Runs |-> "none"]
  /\ revLock = NoOne
  /\ revision = 0
  /\ rev = [r \in Runs |-> 0]
  /\ answer = [r \in Runs |-> "none"]
  /\ published = [step |-> "idle", revision |-> 0, rows |-> {}]

(* SELECT ... FROM pg_advisory_lock(lockKey), on the run's own session. *)
TakeLock(r) ==
  /\ pc[r] = "start"
  /\ LockIsFree(r)
  /\ lock' = [lock EXCEPT ![Source(r)] = Held(r, "first")]
  /\ pc' = [pc EXCEPT ![r] = "locked"]
  /\ backend' = [backend EXCEPT ![r] = "idle"]
  /\ UNCHANGED <<date, force, asked, rows, stored, saves, revLock, revision, rev, answer, published>>

(* newestLoadedFileDate counts only rows that say "succeeded". *)
Newest(s) ==
  LET days == {date[r] : r \in {each \in rows : Source(each) = s /\ saves[each] = "succeeded"}}
  IN IF days = {} THEN 0 ELSE CHOOSE day \in days : \A other \in days : other <= day

(* A source may ask for the newest day's file again. PriceAgain.tla has when prices do. *)
CheckDate(r) ==
  /\ pc[r] = "locked"
  /\ \E again \in BOOLEAN :
       /\ again => date[r] = Newest(Source(r))
       /\ saves' = [saves EXCEPT ![r] =
            IF force[r] \/ again \/ date[r] > Newest(Source(r)) THEN "succeeded" ELSE "unchanged"]
  /\ pc' = [pc EXCEPT ![r] = "checked"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, revLock, revision, rev, answer, published>>

(* saveWithRow: BEGIN, then source.save. What it writes is seen by no one until it commits. *)
Save(r) ==
  /\ pc[r] = "checked"
  /\ backend' = [backend EXCEPT ![r] = "open"]
  /\ pc' = [pc EXCEPT ![r] = "saved"]
  /\ UNCHANGED <<date, force, asked, lock, rows, stored, saves, revLock, revision, rev, answer, published>>

(* recordSearchChange: the row's lock lasts until the transaction ends. A save that changed
   nothing search reads skips it. *)
TakeRevision(r) ==
  /\ pc[r] = "saved"
  /\ RevisionRowIsFree
  /\ revLock' = r
  /\ rev' = [rev EXCEPT ![r] = revision + 1]
  /\ pc' = [pc EXCEPT ![r] = "logged"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revision, answer, published>>

SkipRevision(r) ==
  /\ pc[r] = "saved"
  /\ pc' = [pc EXCEPT ![r] = "logged"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revLock, revision, rev, answer, published>>

(* logRun and `pending = { id, outcome }`, then the driver sends COMMIT. *)
SendCommit(r) ==
  /\ pc[r] = "logged"
  /\ asked' = [asked EXCEPT ![r] = TRUE]
  /\ backend' = [backend EXCEPT ![r] = "committing"]
  /\ pc' = [pc EXCEPT ![r] = "waiting"]
  /\ lock' = IF KeepsLockToCommit THEN lock ELSE [lock EXCEPT ![Source(r)] = Free]
  /\ UNCHANGED <<date, force, rows, stored, saves, revLock, revision, rev, answer, published>>

(* Postgres commits, whether or not the client is still there. *)
Commit(r) ==
  /\ backend[r] = "committing"
  /\ backend' = [backend EXCEPT ![r] = "committed"]
  /\ rows' = rows \cup {r}
  /\ stored' = IF saves[r] = "succeeded" THEN [stored EXCEPT ![Source(r)] = r] ELSE stored
  /\ revision' = IF rev[r] > 0 THEN rev[r] ELSE revision
  /\ revLock' = IF revLock = r THEN NoOne ELSE revLock
  /\ UNCHANGED <<date, force, pc, asked, lock, saves, rev, answer, published>>

(* Postgres rolls back: its client is gone, the save failed or the commit did. *)
Abort(r) ==
  /\ \/ backend[r] = "committing"
     \/ backend[r] = "open" /\ pc[r] \notin {"checked", "saved", "logged"}
  /\ backend' = [backend EXCEPT ![r] = "aborted"]
  /\ revLock' = IF revLock = r THEN NoOne ELSE revLock
  /\ UNCHANGED <<date, force, pc, asked, lock, rows, stored, saves, revision, rev, answer, published>>

(* A session ends its transaction before it lets go of its session lock. *)
CloseSession(r) ==
  /\ pc[r] \notin {"locked", "checked", "saved", "logged", "waiting"}
  /\ backend[r] \in {"idle", "committed", "aborted"}
  /\ backend' = [backend EXCEPT ![r] = "gone"]
  /\ lock' = [lock EXCEPT ![Source(r)] = IF @ = Held(r, "first") THEN Free ELSE @]
  /\ UNCHANGED <<date, force, pc, asked, rows, stored, saves, revLock, revision, rev, answer, published>>

(* COMMIT's own reply arrives. *)
Committed(r) ==
  /\ pc[r] = "waiting"
  /\ backend[r] = "committed"
  /\ answer' = [answer EXCEPT ![r] = saves[r]]
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revLock, revision, rev, published>>

(* An error reaches the catch block: a brake, a bad file, a failed statement or commit, or
   a lost connection, which may be noticed before or after Postgres is done. *)
Fail(r) ==
  /\ pc[r] \in {"locked", "checked", "saved", "logged", "waiting"}
  /\ pc' = [pc EXCEPT ![r] = "failed"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revLock, revision, rev, answer, published>>

(* The catch block's own session. With no COMMIT sent, the run failed. *)
Report(r) ==
  /\ pc[r] = "failed"
  /\ ~asked[r]
  /\ answer' = [answer EXCEPT ![r] = "failed"]
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revLock, revision, rev, published>>

(* A row that can be read proves the commit. *)
Look(r) ==
  /\ pc[r] = "failed"
  /\ asked[r]
  /\ IF r \in rows
     THEN /\ answer' = [answer EXCEPT ![r] = saves[r]]
          /\ pc' = [pc EXCEPT ![r] = "done"]
     ELSE /\ pc' = [pc EXCEPT ![r] = "looked"]
          /\ UNCHANGED answer
  /\ UNCHANGED <<date, force, backend, asked, lock, rows, stored, saves, revLock, revision, rev, published>>

(* A missing row proves nothing until the first session has let go of the lock. *)
LockAgain(r) ==
  /\ pc[r] = "looked"
  /\ FirstSessionLetGo(r)
  /\ lock' = [lock EXCEPT ![Source(r)] = IF @ = Free THEN Held(r, "second") ELSE @]
  /\ pc' = [pc EXCEPT ![r] = "locked again"]
  /\ UNCHANGED <<date, force, backend, asked, rows, stored, saves, revLock, revision, rev, answer, published>>

(* lock_timeout, or this session is lost too: "The file may have been saved." *)
GiveUp(r) ==
  /\ pc[r] \in {"looked", "locked again"}
  /\ answer' = [answer EXCEPT ![r] = "unsure"]
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ lock' = [lock EXCEPT ![Source(r)] = IF @ = Held(r, "second") THEN Free ELSE @]
  /\ UNCHANGED <<date, force, backend, asked, rows, stored, saves, revLock, revision, rev, published>>

LookAgain(r) ==
  /\ pc[r] = "locked again"
  /\ answer' = [answer EXCEPT ![r] = IF r \in rows THEN saves[r] ELSE "failed"]
  /\ pc' = [pc EXCEPT ![r] = "done"]
  /\ lock' = [lock EXCEPT ![Source(r)] = IF @ = Held(r, "second") THEN Free ELSE @]
  /\ UNCHANGED <<date, force, backend, asked, rows, stored, saves, revLock, revision, rev, published>>

(* publish-search.ts reads the revision, then builds from later reads. *)
ReadRevision ==
  /\ published.step = "idle"
  /\ revision > 0
  /\ published' = [step |-> "read",
                    revision |-> IF ReadsRevisionFirst THEN revision ELSE 0,
                    rows |-> IF ReadsRevisionFirst THEN {} ELSE rows]
  /\ UNCHANGED <<date, force, pc, backend, asked, lock, rows, stored, saves, revLock, revision, rev, answer>>

Build ==
  /\ published.step = "read"
  /\ published' = [step |-> "built",
                    revision |-> IF ReadsRevisionFirst THEN published.revision ELSE revision,
                    rows |-> IF ReadsRevisionFirst THEN rows ELSE published.rows]
  /\ UNCHANGED <<date, force, pc, backend, asked, lock, rows, stored, saves, revLock, revision, rev, answer>>

PublishAgain ==
  /\ published.step = "built"
  /\ published' = [step |-> "idle", revision |-> 0, rows |-> {}]
  /\ UNCHANGED <<date, force, pc, backend, asked, lock, rows, stored, saves, revLock, revision, rev, answer>>

Finished ==
  /\ \A r \in Runs : pc[r] = "done" /\ backend[r] = "gone"
  /\ UNCHANGED vars

(* A step that needs no new failure and no lock_timeout. *)
Goes(r) ==
  \/ TakeLock(r) \/ CheckDate(r) \/ Save(r) \/ TakeRevision(r) \/ SkipRevision(r)
  \/ SendCommit(r) \/ Commit(r) \/ Abort(r) \/ CloseSession(r) \/ Committed(r)
  \/ (backend[r] = "aborted" /\ Fail(r))
  \/ Report(r) \/ Look(r) \/ LockAgain(r) \/ LookAgain(r)

Runner == \E r \in Runs : Goes(r) \/ Fail(r) \/ GiveUp(r)
Next == Runner \/ ReadRevision \/ Build \/ PublishAgain \/ Finished
Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
(* A run between its date check and the end of its transaction, as Postgres sees it. *)
Inside(r) == backend[r] \in {"open", "committing"} \/ pc[r] = "checked"

OneAtATime ==
  \A a, b \in Runs : a # b /\ Source(a) = Source(b) => ~(Inside(a) /\ Inside(b))

SaverHoldsLock == \A r \in Runs : Inside(r) => lock[Source(r)] = Held(r, "first")

OutcomeIsTrue ==
  \A r \in Runs :
    /\ answer[r] \in {"succeeded", "unchanged"} => r \in rows /\ answer[r] = saves[r]
    /\ answer[r] = "failed" => r \notin rows

StoredIsCommitted ==
  \A s \in Sources : stored[s] = NoOne \/ (stored[s] \in rows /\ saves[stored[s]] = "succeeded")

RevisionsInOrder ==
  \A a, b \in Runs :
    rev[a] > 0 /\ b \in rows /\ rev[a] <= rev[b] /\ a # b
      => IF a \in rows THEN rev[a] < rev[b] ELSE backend[a] \in {"aborted", "gone"}

SnapshotIsWhole ==
  published.step = "built" =>
    \A r \in rows : rev[r] > 0 /\ rev[r] <= published.revision => r \in published.rows

(* TLC's own deadlock check can't show this: a run may fail at any step, and the publisher
   goes round for ever. *)
NeverStuck ==
  (\A r \in Runs : pc[r] = "done" /\ backend[r] = "gone") \/ \E r \in Runs : ENABLED Goes(r)

OnlyForceGoesBack ==
  [][\A s \in Sources :
       stored'[s] # stored[s] /\ stored[s] # NoOne
         => force[stored'[s]] \/ date[stored'[s]] >= date[stored[s]]]_vars
=============================================================================
