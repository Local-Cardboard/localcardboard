---------------------------- MODULE ReplaceFile ----------------------------
(***************************************************************************)
(* replaceFile in apps/api/src/lib/stock-alert-file.ts, step by step, on a  *)
(* POSIX file system that may lose anything not flushed at a power cut:     *)
(* write <path>.next and flush it, rename it over the path, flush the       *)
(* folder. apps/api/test/proofs/updater-alerts-sender.test.ts checks that    *)
(* the real function takes these steps in this order.                       *)
(*                                                                         *)
(* Claims, for a cut or a death at any step:                                *)
(* - Whole: a reader, now or after the cut, finds one whole version.        *)
(* - Kept: once a call has returned, no older version comes back.           *)
(*                                                                         *)
(* Bounds: Versions calls in a row, and one power cut at any point, after   *)
(* which the next call starts over. One writer for each path, as both       *)
(* callers use the same <path>.next. The kernel may flush any file or the   *)
(* folder early. The model says nothing about a disk that lies.             *)
(***************************************************************************)
EXTENDS Naturals

CONSTANTS Versions

Files == 0..Versions * 2  \* each call that writes makes a new file; 0 is the first version
Part == Versions + 1      \* a file only some of whose bytes are there

VARIABLES
    data, kept,      \* each file's version in memory and on disk
    path, next,      \* the file each name in the folder has in memory; 99 is none
    pathOnDisk, nextOnDisk,
    step, version,   \* the call in progress
    returned,        \* the version of the last call that returned
    cut, fresh       \* a power cut happened; the next unused file

vars == <<data, kept, path, next, pathOnDisk, nextOnDisk, step, version, returned, cut, fresh>>
disk == <<kept, pathOnDisk, nextOnDisk>>
None == 99

Init ==
    /\ data = [f \in Files |-> 0] /\ kept = [f \in Files |-> IF f = 0 THEN 0 ELSE Part]
    /\ path = 0 /\ next = None /\ pathOnDisk = 0 /\ nextOnDisk = None
    /\ step = "write" /\ version = 1 /\ returned = 0 /\ cut = FALSE /\ fresh = 1

\* writeFileSync opens or empties <path>.next, then writes. It can stop half way.
Open ==
    /\ step = "write" /\ version <= Versions /\ step' = "fill"
    /\ IF next = None THEN next' = fresh /\ fresh' = fresh + 1 ELSE UNCHANGED <<next, fresh>>
    /\ data' = [data EXCEPT ![next'] = Part]
    /\ UNCHANGED <<disk, path, version, returned, cut>>
Fill == step = "fill" /\ step' = "flush" /\ data' = [data EXCEPT ![next] = version]
        /\ UNCHANGED <<disk, path, next, version, returned, cut, fresh>>
\* flush: true
Flush == step = "flush" /\ step' = "rename" /\ kept' = [kept EXCEPT ![next] = data[next]]
         /\ UNCHANGED <<data, path, next, pathOnDisk, nextOnDisk, version, returned, cut, fresh>>
Rename == step = "rename" /\ step' = "folder" /\ path' = next /\ next' = None
          /\ UNCHANGED <<data, disk, version, returned, cut, fresh>>
FlushFolder == step = "folder" /\ step' = "return" /\ pathOnDisk' = path /\ nextOnDisk' = next
               /\ UNCHANGED <<data, kept, path, next, version, returned, cut, fresh>>
Return == step = "return" /\ step' = "write" /\ returned' = version /\ version' = version + 1
          /\ UNCHANGED <<data, disk, path, next, cut, fresh>>

\* The kernel writes something back early.
Early ==
    /\ \/ \E f \in Files : kept' = [kept EXCEPT ![f] = data[f]] /\ UNCHANGED <<pathOnDisk, nextOnDisk>>
       \/ pathOnDisk' = path /\ nextOnDisk' = next /\ UNCHANGED kept
    /\ UNCHANGED <<data, path, next, step, version, returned, cut, fresh>>
\* The program dies and leaves the files, or the power goes and leaves what is on disk. The
\* next run reads the path and writes its next version.
Die == step # "write" /\ step' = "write" /\ version' = version + 1 /\ version < Versions
       /\ UNCHANGED <<data, disk, path, next, returned, cut, fresh>>
PowerCut ==
    /\ ~cut /\ cut' = TRUE /\ step' = "write" /\ version' = version + 1
    /\ data' = kept /\ path' = pathOnDisk /\ next' = nextOnDisk
    /\ UNCHANGED <<disk, returned, fresh>>

Next == Open \/ Fill \/ Flush \/ Rename \/ FlushFolder \/ Return \/ Early \/ Die \/ PowerCut
Spec == Init /\ [][Next]_vars

Whole == data[path] # Part
Kept == data[path] >= returned

=============================================================================
