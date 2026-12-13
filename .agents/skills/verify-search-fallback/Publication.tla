---------------------------- MODULE Publication ----------------------------
EXTENDS Naturals, TLC

CONSTANTS MaxChanges, MaxAttempts

VARIABLES revision, full, published, generation, dated, confirmations,
          stage, change, observed, attempt, disk, live, standby,
          client, permitted, used, off

database == <<revision, full, published, generation, dated, confirmations>>
publisher == <<stage, change, observed, attempt, disk, live, standby>>
request == <<client, permitted, used, off>>
vars == <<database, publisher, request>>

target == change.revision
base == change.published

Revisions == 0..MaxChanges
Attempts == 0..MaxAttempts
Gen(n) == n + 1
candidate == Gen(attempt)
Generations == {0} \cup {Gen(n) : n \in Attempts}
Refused == IF off THEN "unavailable" ELSE "postgres"

Init ==
    /\ revision = 0 /\ full = 0 /\ published = 0
    /\ generation \in {0, Gen(0)}
    /\ dated = [i \in Revisions |-> 0]
    /\ confirmations = {}
    /\ stage = "idle" /\ observed = 0
    /\ change = [revision |-> 0, published |-> 0, full |-> 0, generation |-> 0]
    /\ attempt = 0 /\ disk = Gen(0) /\ live = Gen(0) /\ standby = Gen(0)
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

ReadChange ==
    /\ stage = "idle" /\ attempt < MaxAttempts
    /\ change' = [revision |-> revision, published |-> published,
                  full |-> full, generation |-> generation]
    /\ attempt' = attempt + 1 /\ stage' = "read"
    /\ UNCHANGED <<database, observed, disk, live, standby, request>>

ChooseStandby ==
    /\ stage = "read"
    /\ change.generation = standby /\ disk = standby
    /\ live' = standby /\ standby' = live
    /\ observed' = standby /\ stage' = "promoted"
    /\ UNCHANGED <<database, change, attempt, disk, request>>

CheckBase ==
    /\ stage \in {"read", "promoted"}
    /\ observed' = live
    /\ LET compatible == change.generation = live /\ disk = live
           stock == compatible /\ change.full <= base
       IN \E allowFull \in BOOLEAN :
            stage' = IF compatible /\ target = base THEN "idle"
                     ELSE IF stock THEN "stock"
                     ELSE IF allowFull THEN "full" ELSE "idle"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, request>>

LoadCandidate ==
    /\ stage \in {"stock", "full"}
    /\ live' = candidate /\ stage' = "loaded"
    /\ UNCHANGED <<database, change, observed, attempt, disk, standby, request>>

CheckCandidate ==
    /\ stage = "loaded" /\ observed' = live /\ live = candidate
    /\ stage' = "checked"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, request>>

Install ==
    /\ stage = "checked"
    /\ disk' = candidate /\ stage' = "installed"
    /\ UNCHANGED <<database, change, observed, attempt, live, standby, request>>

ReloadInstalled ==
    /\ stage = "installed"
    /\ live' = disk /\ stage' = "reloaded"
    /\ UNCHANGED <<database, change, observed, attempt, disk, standby, request>>

CheckInstalled ==
    /\ stage = "reloaded" /\ observed' = live /\ live = candidate
    /\ stage' = "verified"
    /\ UNCHANGED <<database, change, attempt, disk, live, standby, request>>

Acknowledge ==
    /\ stage = "verified" /\ published = base
    /\ published' = target
    /\ generation' = candidate
    /\ dated' = [i \in Revisions |->
         IF i > 0 /\ i <= published' /\ dated[i] = 0 THEN attempt ELSE dated[i]]
    /\ confirmations' = confirmations \cup
         {[rev |-> target, at |-> attempt, matched |-> published = base]}
    /\ stage' = "idle"
    /\ UNCHANGED <<revision, full, change, observed, attempt, disk, live, standby, request>>

StopPublisher ==
    /\ stage # "idle"
    /\ stage' = "idle"
    /\ UNCHANGED <<database, change, observed, attempt, disk, live, standby, request>>

OwnerReload ==
    /\ live # Gen(0)
    /\ live' = Gen(0)
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, standby, request>>

Restart ==
    /\ live # disk
    /\ live' = disk
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, standby, request>>

RestartStandby ==
    /\ standby # disk
    /\ standby' = disk
    /\ UNCHANGED <<database, stage, change, observed, attempt, disk, live, request>>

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
    \/ RestartStandby
    \/ ReadPublication \/ UseTables \/ DaemonCall \/ StandbyCall \/ DaemonFailure \/ Finished

Spec == Init /\ [][Next]_vars

ChartNext ==
    \/ SaveImport \/ ReadChange \/ ChooseStandby \/ CheckBase \/ LoadCandidate \/ CheckCandidate
    \/ Install \/ ReloadInstalled \/ CheckInstalled \/ Acknowledge
    \/ RestartStandby
    \/ ReadPublication \/ DaemonCall \/ StandbyCall \/ DaemonFailure \/ Finished

ChartSpec == (Init /\ generation = Gen(0) /\ ~off) /\ [][ChartNext]_vars

TypeOK ==
    /\ revision \in Revisions /\ published \in 0..revision /\ full \in 0..revision
    /\ generation \in Generations /\ dated \in [Revisions -> Attempts]
    /\ confirmations \subseteq [rev : Revisions, at : Attempts, matched : BOOLEAN]
    /\ target \in 0..revision /\ base \in 0..target /\ change.full \in 0..target
    /\ change.generation \in Generations /\ observed \in Generations
    /\ attempt \in Attempts /\ disk \in Generations \ {0} /\ live \in Generations \ {0}
    /\ standby \in Generations \ {0}
    /\ stage \in {"idle","read","promoted","stock","full","loaded","checked","installed","reloaded","verified"}
    /\ client \in {"new","ready","compiled","answered","postgres","unavailable"}
    /\ permitted \subseteq Generations /\ used \in Generations /\ off \in BOOLEAN

AuthorizedPromotion ==
    stage = "promoted" => observed = change.generation /\ observed = disk

CompatibleStock ==
    stage = "stock" => change.full <= base /\ change.generation = disk /\ observed = disk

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
