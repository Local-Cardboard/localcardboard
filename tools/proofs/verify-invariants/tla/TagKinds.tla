------------------------------ MODULE TagKinds ------------------------------
(* The function tag file and the art tag file, saved at the same time.

   Claims:
   - The IDs a save skips are those the other kind holds as it commits (SkipsAreCurrent).
   - However the two saves interleave, the tag table holds what saving the files one after
     the other would leave, so a tag ID has one kind, and the text of that kind's file
     (AsIfOneByOne).
   - Neither save fails on the other's row (NoSaveBreaks), and the two never wait for each
     other (NeverStuck).

   Bounds: two tag IDs, any subset of them in each file and in the table before, each
   under either kind. A tag's text is the file it came from, or "before". Each statement sees what was committed before it began, as read
   committed does. Either save may roll back at any step.

   Stands for applyTags and tagsStoredAsOtherKind (apps/api/src/db/tags.ts), and the
   search_publication row that recordSearchChange locks after them. A tag with an odd line
   is left out: it is staged as it was stored. *)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS Ids, NoOne

Kinds == {"function", "art"}
Other(kind) == IF kind = "art" THEN "function" ELSE "art"
Nothing == "none"

VARIABLES
  before,     \* the tag table at the start
  file,       \* the IDs in each kind's file
  table,      \* the committed tag table: each ID's kind, or "none"
  text,       \* whose text each stored tag has: a kind's file, "before" or "none"
  pc,         \* each save's step
  skipped,    \* the IDs each save skips
  adds,       \* the rows a save inserted, unseen until it commits
  updates,    \* the rows it gave its file's text
  removes,    \* the rows it deleted
  tableLock,  \* the save holding LOCK TABLE tag
  revLock,    \* the save holding search_publication's row
  order,      \* the saves that committed, in order
  broken      \* whether an insert met another save's row

vars == <<before, file, table, text, pc, skipped, adds, updates, removes, tableLock, revLock,
          order, broken>>

(* What a mutant changes, by name. *)
LocksTable == TRUE
LocksFirst == TRUE

(* The text of the tags in the table before. *)
FirstText == [id \in Ids |-> IF before[id] = Nothing THEN Nothing ELSE "before"]

Init ==
  /\ before \in [Ids -> Kinds \cup {Nothing}]
  /\ file \in [Kinds -> SUBSET Ids]
  /\ table = before
  /\ text = FirstText
  /\ pc = [kind \in Kinds |-> IF LocksFirst THEN "lock" ELSE "check"]
  /\ skipped = [kind \in Kinds |-> {}]
  /\ adds = [kind \in Kinds |-> {}]
  /\ updates = [kind \in Kinds |-> {}]
  /\ removes = [kind \in Kinds |-> {}]
  /\ tableLock = NoOne
  /\ revLock = NoOne
  /\ order = <<>>
  /\ broken = FALSE

To(kind, step) == pc' = [pc EXCEPT ![kind] = step]

(* LOCK TABLE tag IN SHARE ROW EXCLUSIVE MODE, held until the transaction ends. *)
Lock(kind) ==
  /\ pc[kind] = "lock"
  /\ ~LocksTable \/ tableLock = NoOne
  /\ tableLock' = IF LocksTable THEN kind ELSE NoOne
  /\ To(kind, IF LocksFirst THEN "check" ELSE "delete")
  /\ UNCHANGED <<before, file, table, text, skipped, adds, updates, removes, revLock, order,
                 broken>>

(* tagsStoredAsOtherKind *)
Check(kind) ==
  /\ pc[kind] = "check"
  /\ skipped' = [skipped EXCEPT ![kind] = {id \in file[kind] : table[id] = Other(kind)}]
  /\ To(kind, IF LocksFirst THEN "delete" ELSE "lock")
  /\ UNCHANGED <<before, file, table, text, adds, updates, removes, tableLock, revLock, order,
                 broken>>

Staged(kind) == file[kind] \ skipped[kind]

(* DELETE FROM tag t WHERE t.kind = kind AND NOT EXISTS (the staged ID) *)
Delete(kind) ==
  /\ pc[kind] = "delete"
  /\ removes' = [removes EXCEPT ![kind] = {id \in Ids : table[id] = kind /\ id \notin Staged(kind)}]
  /\ To(kind, "update")
  /\ UNCHANGED <<before, file, table, text, skipped, adds, updates, tableLock, revLock, order,
                 broken>>

(* UPDATE tag t ... FROM the staged tags s WHERE t.id = s.id, whatever kind the row is. It
   waits for a row that another open save deleted or updated. *)
Update(kind) ==
  /\ pc[kind] = "update"
  /\ LET found == {id \in Staged(kind) : table[id] # Nothing}
     IN /\ found \cap (removes[Other(kind)] \cup updates[Other(kind)]) = {}
        /\ updates' = [updates EXCEPT ![kind] = found]
  /\ To(kind, "insert")
  /\ UNCHANGED <<before, file, table, text, skipped, adds, removes, tableLock, revLock, order,
                 broken>>

(* INSERT INTO tag ... WHERE NOT EXISTS (SELECT 1 FROM tag t WHERE t.id = s.id). An insert
   of an ID that another open save inserted waits for it, and fails once it commits. *)
Insert(kind) ==
  /\ pc[kind] = "insert"
  /\ LET new == {id \in Staged(kind) : table[id] = Nothing}
     IN /\ new \cap adds[Other(kind)] = {}
        /\ adds' = [adds EXCEPT ![kind] = new]
  /\ To(kind, "revise")
  /\ UNCHANGED <<before, file, table, text, skipped, updates, removes, tableLock, revLock, order,
                 broken>>

(* recordSearchChange: the second lock, in both saves. *)
Revise(kind) ==
  /\ pc[kind] = "revise"
  /\ revLock = NoOne
  /\ revLock' = kind
  /\ To(kind, "commit")
  /\ UNCHANGED <<before, file, table, text, skipped, adds, updates, removes, tableLock, order,
                 broken>>

LetGo(kind) ==
  /\ tableLock' = IF tableLock = kind THEN NoOne ELSE tableLock
  /\ revLock' = IF revLock = kind THEN NoOne ELSE revLock

Commit(kind) ==
  /\ pc[kind] = "commit"
  /\ broken' = (broken \/ \E id \in adds[kind] : table[id] # Nothing)
  /\ table' = [id \in Ids |-> IF id \in adds[kind] THEN kind
                              ELSE IF id \in removes[kind] THEN Nothing ELSE table[id]]
  /\ text' = [id \in Ids |-> IF id \in adds[kind] \cup updates[kind] THEN kind
                             ELSE IF id \in removes[kind] THEN Nothing ELSE text[id]]
  /\ order' = Append(order, kind)
  /\ To(kind, "done")
  /\ LetGo(kind)
  /\ UNCHANGED <<before, file, skipped, adds, updates, removes>>

(* A brake, an error or a lost connection. *)
RollBack(kind) ==
  /\ pc[kind] # "done"
  /\ adds' = [adds EXCEPT ![kind] = {}]
  /\ updates' = [updates EXCEPT ![kind] = {}]
  /\ removes' = [removes EXCEPT ![kind] = {}]
  /\ To(kind, "done")
  /\ LetGo(kind)
  /\ UNCHANGED <<before, file, table, text, skipped, order, broken>>

Finished == (\A kind \in Kinds : pc[kind] = "done") /\ UNCHANGED vars

(* A step that no failure brings about. *)
Goes(kind) ==
  \/ Lock(kind) \/ Check(kind) \/ Delete(kind) \/ Update(kind) \/ Insert(kind)
  \/ Revise(kind) \/ Commit(kind)

Next == (\E kind \in Kinds : Goes(kind) \/ RollBack(kind)) \/ Finished

Spec == Init /\ [][Next]_vars

-----------------------------------------------------------------------------
SkipsAreCurrent ==
  \A kind \in Kinds :
    pc[kind] = "commit" => skipped[kind] = {id \in file[kind] : table[id] = Other(kind)}

(* One whole save, alone: the other kind's tags stay as they are, and this kind's become its
   file's, with its text. *)
Alone(kind, held) ==
  [id \in Ids |-> IF held[id].kind = Other(kind) THEN held[id]
                  ELSE IF id \in file[kind] THEN [kind |-> kind, text |-> kind]
                  ELSE [kind |-> Nothing, text |-> Nothing]]

First == [id \in Ids |-> [kind |-> before[id], text |-> FirstText[id]]]

OneByOne ==
  CASE Len(order) = 0 -> First
    [] Len(order) = 1 -> Alone(order[1], First)
    [] Len(order) = 2 -> Alone(order[2], Alone(order[1], First))

AsIfOneByOne == [id \in Ids |-> [kind |-> table[id], text |-> text[id]]] = OneByOne
NoSaveBreaks == ~broken

(* TLC's own deadlock check can't show this: a save may roll back at any step. *)
NeverStuck ==
  (\A kind \in Kinds : pc[kind] = "done") \/ \E kind \in Kinds : ENABLED Goes(kind)
=============================================================================
