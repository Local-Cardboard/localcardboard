------------------------------ MODULE SetCodes ------------------------------
\* Claim: an import's set changes never put two current sets on one code, in whatever order
\* Postgres updates a statement's rows, so card_set_current_code_idx never fails an import.
\* Sets may swap codes, take a dropped set's code or come back with a new one.
\*
\* Bounds: 3 sets, 3 codes and any number of imports, each listing any sets under any
\* distinct codes (checkCodes, apps/api/src/lib/scryfall/api.ts).
\*
\* Stands for mergeTable in apps/api/src/db/scryfall.ts, one action a statement, and
\* card_set_current_code_idx in apps/api/src/db/schema.ts. Postgres checks a unique index
\* after each row, so every row is its own step here. importRunLock (import-run.ts) runs one
\* set import at a time, so nothing else writes between the steps.
EXTENDS Naturals, Sequences, TLC

CONSTANTS Sets, Codes, None

VARIABLES
    rows,     \* each stored set's code, whether it is current and its former codes
    staged,   \* the code the file gives each set, or None
    step,     \* the statement running
    todo,     \* the rows that statement still has to write
    held      \* every code each set has had, to check former codes against

vars == <<rows, staged, step, todo, held>>

Alike == Permutations(Sets) \cup Permutations(Codes)

\* A set's own UUID, which no set code equals.
Own(x) == <<x>>

Statements == <<"mark missing", "park codes", "write", "bring back", "add", "done">>
Position(s) == CHOOSE i \in 1..Len(Statements) : Statements[i] = s
After(s) == Statements[Position(s) + 1]

Stored == {x \in Sets : rows[x] # None}
Current == {x \in Stored : rows[x].current}
Staged == {x \in Sets : staged[x] # None}
Files == {f \in [Sets -> Codes \cup {None}] :
            \A x, y \in Sets : f[x] # None /\ f[x] = f[y] => x = y}

\* The rows a statement's WHERE finds, read once as it starts.
Matches(s) ==
    CASE s = "mark missing" -> Current \ Staged
      [] s = "park codes" -> {x \in Stored \cap Staged : rows[x].code # staged[x]}
      [] s = "write" -> {x \in Stored \cap Staged : rows[x].code # staged[x]}
      [] s = "bring back" -> {x \in Stored \cap Staged : ~rows[x].current}
      [] s = "add" -> Staged \ Stored
      [] s = "done" -> {}

Written(s, x) ==
    CASE s = "mark missing" -> [rows[x] EXCEPT !.current = FALSE]
      [] s = "park codes" -> [rows[x] EXCEPT !.code = Own(x), !.former = @ \cup {rows[x].code}]
      [] s = "write" -> [rows[x] EXCEPT !.code = staged[x]]
      [] s = "bring back" -> [rows[x] EXCEPT !.current = TRUE]
      [] s = "add" -> [code |-> staged[x], current |-> TRUE, former |-> {}]

Init ==
    /\ rows = [x \in Sets |-> None]
    /\ staged = [x \in Sets |-> None]
    /\ step = "done"
    /\ todo = {}
    /\ held = [x \in Sets |-> {}]

StartImport ==
    /\ step = "done"
    /\ staged' \in Files
    /\ step' = Statements[1]
    /\ UNCHANGED <<rows, held>>
    /\ todo' = Matches(Statements[1])'

WriteRow(x) ==
    /\ x \in todo
    /\ rows' = [rows EXCEPT ![x] = Written(step, x)]
    /\ todo' = todo \ {x}
    /\ held' = [held EXCEPT ![x] = @ \cup ({rows'[x].code} \cap Codes)]
    /\ UNCHANGED <<staged, step>>

NextStatement ==
    /\ step # "done"
    /\ todo = {}
    /\ step' = After(step)
    /\ todo' = Matches(step')
    /\ UNCHANGED <<rows, staged, held>>

Next == StartImport \/ NextStatement \/ \E x \in Sets : WriteRow(x)

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ \A x \in Stored : rows[x].code \in Codes \cup {Own(x)} /\ rows[x].former \subseteq Codes
    /\ todo \subseteq Sets

\* card_set_current_code_idx, after every row.
OneCurrentSetACode ==
    \A x, y \in Current : rows[x].code = rows[y].code => x = y

\* After an import the current sets are the file's, with its codes.
CurrentAsFiled ==
    step = "done" => Current = Staged /\ \A x \in Current : rows[x].code = staged[x]

\* A set keeps every code it has had. heldAlone (apps/api/src/db/search/set-lookup.ts) reads
\* them: a printing with no set ID could be from any set that has had its code.
KeepsFormerCodes ==
    step = "done" => \A x \in Stored : held[x] \subseteq rows[x].former \cup {rows[x].code}

=============================================================================
