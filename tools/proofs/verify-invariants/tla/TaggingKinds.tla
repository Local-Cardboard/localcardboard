---------------------------- MODULE TaggingKinds ----------------------------
\* Claim: a stored tagging's filled column always matches its tag's kind, and a tag ID never
\* changes kind while stored, though the function and art files are saved by two runs at once.
\*
\* Bounds: 2 savers, one a file, 2 tag IDs either file may list, and any number of saves,
\* each of which may roll back at any step.
\*
\* Stands for applyTags in apps/api/src/db/tags.ts, one action a statement. At read committed,
\* a statement sees what others have committed and what its own transaction wrote. A tag's
\* own columns and the taggings' other half don't matter here, so a tagging is a tag ID and
\* the column it fills. tagging_one_id (apps/api/src/db/schema.ts) allows only one column.
EXTENDS Naturals

CONSTANTS Ids, None

Kinds == {"function", "art"}
Other(k) == CHOOSE o \in Kinds : o # k

VARIABLES
    tags,      \* each committed tag's kind, or None
    taggings,  \* the committed <<tag ID, column>> pairs
    lock,      \* the saver that holds SHARE ROW EXCLUSIVE on tag, or None
    save       \* what each saver is doing

vars == <<tags, taggings, lock, save>>

Idle == [at |-> "idle", listed |-> {}, plus |-> {}, minus |-> {}, tagsPlus |-> {}, tagsMinus |-> {}]

TagSeen(k, i) ==
    IF i \in save[k].tagsPlus THEN k
    ELSE IF i \in save[k].tagsMinus THEN None ELSE tags[i]
TaggingsSeen(k) == (taggings \ save[k].minus) \cup save[k].plus

Init ==
    /\ tags = [i \in Ids |-> None]
    /\ taggings = {}
    /\ lock = None
    /\ save = [k \in Kinds |-> Idle]

\* The download and staging, before the lock.
Stage(k) ==
    /\ save[k].at = "idle"
    /\ \E listed \in SUBSET Ids : save' = [save EXCEPT ![k] = [Idle EXCEPT !.at = "staged", !.listed = listed]]
    /\ UNCHANGED <<tags, taggings, lock>>

\* LOCK TABLE tag IN SHARE ROW EXCLUSIVE MODE, held to the commit.
TakeLock(k) ==
    /\ save[k].at = "staged"
    /\ lock = None
    /\ lock' = k
    /\ save' = [save EXCEPT ![k].at = "locked"]
    /\ UNCHANGED <<tags, taggings>>

\* tagsStoredAsOtherKind, whose tags the save skips.
SkipOtherKind(k) ==
    /\ save[k].at = "locked"
    /\ save' = [save EXCEPT ![k].at = "checked",
                            ![k].listed = {i \in @ : TagSeen(k, i) # Other(k)}]
    /\ lock' = lock
    /\ UNCHANGED <<tags, taggings>>

\* DELETE FROM tagging, which reads its own column only.
RemoveTaggings(k) ==
    /\ save[k].at = "checked"
    /\ save' = [save EXCEPT ![k].at = "taggings removed",
                            ![k].minus = {t \in taggings : t[2] = k /\ t[1] \notin save[k].listed}]
    /\ UNCHANGED <<tags, taggings, lock>>

\* DELETE FROM tag of its own kind. The foreign key takes a deleted tag's taggings with it.
RemoveTags(k) ==
    /\ save[k].at = "taggings removed"
    /\ LET gone == {i \in Ids : tags[i] = k /\ i \notin save[k].listed}
       IN save' = [save EXCEPT ![k].at = "tags removed", ![k].tagsMinus = gone,
                               ![k].minus = @ \cup {t \in taggings : t[1] \in gone}]
    /\ UNCHANGED <<tags, taggings, lock>>

\* INSERT INTO tag, where no row has the ID.
AddTags(k) ==
    /\ save[k].at = "tags removed"
    /\ save' = [save EXCEPT ![k].at = "tags added",
                            ![k].tagsPlus = {i \in save[k].listed : TagSeen(k, i) = None}]
    /\ UNCHANGED <<tags, taggings, lock>>

\* INSERT INTO tagging for every staged tag that has a row, as the foreign key needs one.
AddTaggings(k) ==
    /\ save[k].at = "tags added"
    /\ \A i \in save[k].listed : TagSeen(k, i) # None
    /\ save' = [save EXCEPT ![k].at = "taggings added",
                            ![k].plus = {<<i, k>> : i \in save[k].listed}]
    /\ UNCHANGED <<tags, taggings, lock>>

\* The primary key refuses an ID another save has committed since.
Commit(k) ==
    /\ save[k].at = "taggings added"
    /\ \A i \in save[k].tagsPlus : tags[i] = None \/ i \in save[k].tagsMinus
    /\ tags' = [i \in Ids |-> TagSeen(k, i)]
    /\ taggings' = TaggingsSeen(k)
    /\ lock' = IF lock = k THEN None ELSE lock
    /\ save' = [save EXCEPT ![k] = Idle]

\* The safety brake, an error or a lost connection.
RollBack(k) ==
    /\ save[k].at # "idle"
    /\ lock' = IF lock = k THEN None ELSE lock
    /\ save' = [save EXCEPT ![k] = Idle]
    /\ UNCHANGED <<tags, taggings>>

Next == \E k \in Kinds :
    \/ Stage(k) \/ TakeLock(k) \/ SkipOtherKind(k) \/ RemoveTaggings(k) \/ RemoveTags(k)
    \/ AddTags(k) \/ AddTaggings(k) \/ Commit(k) \/ RollBack(k)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ tags \in [Ids -> Kinds \cup {None}]
    /\ taggings \subseteq Ids \X Kinds
    /\ lock \in Kinds \cup {None}

\* A function tag's taggings hold oracle IDs, and an art tag's hold illustration IDs.
ColumnMatchesKind == \A t \in taggings : tags[t[1]] = t[2]

\* A stored tag keeps its kind for as long as it is stored.
KeepsKind == [][\A i \in Ids : tags[i] # None /\ tags'[i] # None => tags'[i] = tags[i]]_vars

=============================================================================
