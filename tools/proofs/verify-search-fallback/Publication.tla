---------------------------- MODULE Publication ----------------------------
EXTENDS Naturals, TLC

CONSTANTS MaxChanges, MaxAttempts

VARIABLES revision, full, published, generation, dated, confirmations,
          stage, change, observed, attempt, disk, live, standby,
          aside, next, side,
          client, permitted, used, off

database == <<revision, full, published, generation, dated, confirmations>>
publisher == <<stage, change, observed, attempt, disk, live, standby, aside, next, side>>
release == <<aside, next, side>>
request == <<client, permitted, used, off>>
vars == <<database, publisher, request>>

target == change.revision
base == change.published

Revisions == 0..MaxChanges
Attempts == 0..MaxAttempts
Gen(n) == n + 1
candidate == Gen(attempt)
\* A release publishes to a file of its own through a reader of its own. No player asks that reader.
\* Zero means no such file or reader. A direct build starts the reader when the format changed.
Direct == Gen(MaxAttempts) + 1
file == IF aside THEN next ELSE disk
reader == IF aside THEN side ELSE live
Generations == {0, Direct} \cup {Gen(n) : n \in Attempts}
Refused == IF off THEN "unavailable" ELSE "postgres"

Init ==
    /\ revision = 0 /\ full = 0 /\ published = 0
    /\ generation \in {0, Gen(0)}
    /\ dated = [i \in Revisions |-> 0]
    /\ confirmations = {}
    /\ stage = "idle" /\ observed = 0
    /\ change = [revision |-> 0, published |-> 0, full |-> 0, generation |-> 0, disk |-> 0]
    /\ attempt = 0 /\ disk = Gen(0) /\ live = Gen(0) /\ standby = Gen(0)
    /\ aside = FALSE /\ next = 0 /\ side = 0
    /\ client = "new" /\ permitted = {} /\ used = 0 /\ off \in BOOLEAN

SaveImport ==
    /\ revision < MaxChanges
    /\ revision' = revision + 1
    /\ full' \in {full, revision'}
    /\ UNCHANGED <<published, generation, dated, confirmations, publisher, request>>

LegacyAdvance ==
    /\ published < revision
    /\ published' \in (published + 1)..revision
    /\ generation' = 0
    /\ UNCHANGED <<revision, full, dated, confirmations, publisher, request>>

StartRelease ==
    /\ stage = "idle"
    /\ next' = 0 /\ side' \in {disk, Direct}
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, live, standby, aside, request>>

ReadChange ==
    /\ stage = "idle" /\ attempt < MaxAttempts
    /\ aside' \in {FALSE, side # 0}
    /\ change' = [revision |-> revision, published |-> published,
                  full |-> full, generation |-> generation, disk |-> disk]
    /\ attempt' = attempt + 1 /\ stage' = "read"
    /\ UNCHANGED <<database, observed, disk, live, standby, next, side, request>>

ChooseStandby ==
    /\ stage = "read" /\ ~aside
    /\ change.generation = standby /\ disk = standby
    /\ live' = standby /\ standby' = live
    /\ observed' = standby /\ stage' = "promoted"
    /\ UNCHANGED <<database, change, attempt, disk, release, request>>

CheckBase ==
    /\ stage \in {"read", "promoted"}
    /\ observed' = reader
    \* Only a run that may build in full reads the whole file, so only it finds a damaged one here.
    /\ \E allowFull \in BOOLEAN, damaged \in BOOLEAN :
       LET compatible == change.generation = reader /\ file = reader /\ ~(allowFull /\ damaged)
           stock == compatible /\ change.full <= base
       IN   stage' = IF compatible /\ target = base THEN "idle"
                     ELSE IF stock THEN "stock"
                     ELSE IF allowFull THEN "full" ELSE "idle"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, release, request>>

LoadCandidate ==
    /\ stage \in {"stock", "full"}
    /\ live' = IF aside THEN live ELSE candidate
    /\ side' = IF aside THEN candidate ELSE side
    /\ stage' = "loaded"
    /\ UNCHANGED <<database, change, observed, attempt, disk, standby, aside, next, request>>

CheckCandidate ==
    /\ stage = "loaded" /\ observed' = reader /\ reader = candidate
    /\ stage' = "checked"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, release, request>>

Install ==
    /\ stage = "checked"
    /\ disk' = IF aside THEN disk ELSE candidate
    /\ next' = IF aside THEN candidate ELSE next
    /\ stage' = "installed"
    /\ UNCHANGED <<database, change, observed, attempt, live, standby, aside, side, request>>

ReloadInstalled ==
    /\ stage = "installed"
    /\ live' = IF aside THEN live ELSE disk
    /\ side' = IF aside THEN next ELSE side
    /\ stage' = "reloaded"
    /\ UNCHANGED <<database, change, observed, attempt, disk, standby, aside, next, request>>

CheckInstalled ==
    /\ stage = "reloaded" /\ observed' = reader /\ reader = candidate
    /\ stage' = "verified"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, release, request>>

Acknowledge ==
    /\ stage = "verified" /\ published = base
    /\ published' = target
    /\ generation' = candidate
    /\ dated' = [i \in Revisions |->
         IF i > 0 /\ i <= published' /\ dated[i] = 0 THEN attempt ELSE dated[i]]
    /\ confirmations' = confirmations \cup
         {[rev |-> target, at |-> attempt, matched |-> published = base]}
    /\ stage' = "idle"
    /\ UNCHANGED <<revision, full, change, observed, attempt, disk, live, standby, release, request>>

StopPublisher ==
    /\ stage # "idle"
    /\ stage' = "idle"
    /\ UNCHANGED <<database, change, observed, attempt, disk, live, standby, release, request>>

\* The move waits for the lock on the site's file, which a publisher to that file holds throughout.
MoveRelease ==
    /\ stage = "idle" /\ next # 0
    /\ disk' = next /\ next' = 0
    /\ UNCHANGED <<database, stage, change, observed, attempt, live, standby, aside, side, request>>

OwnerReload ==
    /\ live # Gen(0)
    /\ live' = Gen(0)
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, standby, release, request>>

Restart ==
    /\ live # disk
    /\ live' = disk
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, standby, release, request>>

RestartStandby ==
    /\ standby # disk
    /\ standby' = disk
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, live, release, request>>

ReadPublication ==
    /\ client = "new"
    /\ permitted' = {g \in {generation} : g # 0 /\ revision = published}
    /\ used' = IF published = revision THEN generation ELSE 0
    /\ client' = IF used' = 0 THEN Refused ELSE "ready"
    /\ UNCHANGED <<database, publisher, off>>

UseTables ==
    /\ client = "ready"
    /\ \E cached \in ({live, standby} \cup permitted) :
         /\ cached = used
         /\ used' = cached
    /\ client' = "compiled"
    /\ UNCHANGED <<database, publisher, permitted, off>>

DaemonCall ==
    /\ client \in {"ready", "compiled"}
    /\ client' = IF used = live THEN "answered" ELSE Refused
    /\ used' = live
    /\ UNCHANGED <<database, publisher, permitted, off>>

StandbyCall ==
    /\ client \in {"ready", "compiled"}
    /\ client' = IF used = standby THEN "answered" ELSE Refused
    /\ used' = standby
    /\ UNCHANGED <<database, publisher, permitted, off>>

DaemonFailure ==
    /\ client \in {"ready", "compiled"}
    /\ client' = Refused
    /\ UNCHANGED <<database, publisher, permitted, used, off>>

Finished ==
    /\ stage = "idle" /\ client \in {"answered", "postgres", "unavailable"}
    /\ UNCHANGED vars

Next ==
    \/ SaveImport \/ LegacyAdvance \/ ReadChange \/ ChooseStandby \/ CheckBase
    \/ LoadCandidate \/ CheckCandidate \/ Install \/ ReloadInstalled
    \/ CheckInstalled \/ Acknowledge \/ StopPublisher \/ Restart \/ OwnerReload
    \/ RestartStandby \/ StartRelease \/ MoveRelease
    \/ ReadPublication \/ UseTables \/ DaemonCall \/ StandbyCall \/ DaemonFailure \/ Finished

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ revision \in Revisions /\ published \in 0..revision /\ full \in 0..revision
    /\ generation \in Generations /\ dated \in [Revisions -> Attempts]
    /\ confirmations \subseteq [rev : Revisions, at : Attempts, matched : BOOLEAN]
    /\ target \in 0..revision /\ base \in 0..target /\ change.full \in 0..target
    /\ change.generation \in Generations /\ observed \in Generations
    /\ attempt \in Attempts /\ disk \in Generations \ {0} /\ live \in Generations \ {0}
    /\ standby \in Generations \ {0} /\ change.disk \in Generations
    /\ aside \in BOOLEAN /\ next \in Generations /\ side \in Generations
    /\ stage \in {"idle","read","promoted","stock","full","loaded","checked","installed","reloaded","verified"}
    /\ client \in {"new","ready","compiled","answered","postgres","unavailable"}
    /\ permitted \subseteq Generations /\ used \in Generations /\ off \in BOOLEAN

AuthorizedPromotion ==
    stage = "promoted" => observed = change.generation /\ observed = disk

CompatibleStock ==
    stage = "stock" => change.full <= base /\ change.generation = file /\ observed = file

\* Until its publication is confirmed, a release leaves the file that the site's daemon starts from.
ReleaseKeepsFile ==
    aside /\ stage # "idle" => disk = change.disk

ConfirmedReload ==
    stage \in {"checked", "verified"} => observed = candidate

VerifiedRevision ==
    generation # 0 =>
      (generation = Gen(0) /\ published = 0) \/
      (\E c \in confirmations : c.rev = published /\ Gen(c.at) = generation /\ c.matched)

FirstPublication ==
    /\ dated[0] = 0
    /\ \A i \in 1..revision :
        LET covered == {c \in confirmations : c.rev >= i}
        IN IF covered = {} THEN dated[i] = 0
           ELSE /\ \E c \in covered : dated[i] = c.at
                /\ \A c \in covered : dated[i] <= c.at

AuthorizedAnswer ==
    client \in {"ready","compiled","answered"} => used \in permitted

FallbackPolicy ==
    /\ (off => client # "postgres")
    /\ (~off => client # "unavailable")

=============================================================================
