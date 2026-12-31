---------------------------- MODULE DaemonClient ----------------------------
(***************************************************************************)
(* One client of the search daemon, from its socket to its last reply:     *)
(* apps/api/searchd/src/serve/clients.rs, with mio's edge-triggered epoll. *)
(*                                                                         *)
(* Claims, whatever order the bytes, replies and events come in:           *)
(* - NothingStranded: a client below its backlog has no whole request left *)
(*   in its inbox, unless the daemon has listed it to carry on with, and   *)
(*   the daemon watches for just what it can use.                          *)
(* - WaitingCounted: `waiting` is the replies the pool still owes it.      *)
(* - NothingLost: once the daemon has nothing left to do, each request was *)
(*   answered, and a client that ended its sending was let go.             *)
(*                                                                         *)
(* One event takes at most Turn reads and requests from the client, so     *)
(* however fast it sends, the others get their turn.                       *)
(*                                                                         *)
(* Bounds: Requests requests of 2 units, replies of 1 or 2 units, a        *)
(* backlog of Backlog units, a socket that holds Room units each way.      *)
(* Leaves out errors (`broken`), frames over the limit, the sweep and      *)
(* accepting a client.                                                     *)
(***************************************************************************)
EXTENDS Naturals, Sequences

CONSTANTS Requests, Backlog, Room, Turn

Frame == 2

VARIABLES
    unwritten,  \* units the client has yet to send
    arriving,   \* units in the daemon's receive buffer
    closed,     \* the client shut down its sending side
    leaving,    \* units in the daemon's send buffer
    received,   \* units of replies the client has read
    answers,    \* requests answered
    owed,       \* units of their replies
    inbox, unsent, waiting, ended, unfinished, interest, gone,  \* fields of `Client`
    ready,      \* the socket is on epoll's ready list
    working,    \* requests in the pool
    replies     \* units of each reply in the channel

site == <<unwritten, closed, received>>
fields == <<inbox, unsent, waiting, ended, unfinished, interest, gone>>
pool == <<working, replies>>
tally == <<answers, owed>>
vars == <<site, arriving, leaving, fields, ready, pool, tally>>

\* The client as the functions of `Clients` change it within one event. `new` counts the
\* requests handed to the pool, `done` the ones answered and `made` the units of their replies.
\* `turn` is what is left of its turn.
Client == [inbox |-> inbox, unsent |-> unsent, waiting |-> waiting, ended |-> ended,
           unfinished |-> unfinished, turn |-> Turn,
           arriving |-> arriving, leaving |-> leaving, new |-> 0, done |-> 0, made |-> 0]

Min(a, b) == IF a <= b THEN a ELSE b

\* `Client::send` writes what fits when nothing else is unsent, and keeps the rest.
Send(c, units) ==
    LET direct == IF c.unsent = 0 THEN Min(units, Room - c.leaving) ELSE 0
    IN [c EXCEPT !.leaving = @ + direct, !.unsent = @ + units - direct]

Flush(c) ==
    LET n == Min(c.unsent, Room - c.leaving)
    IN [c EXCEPT !.leaving = @ + n, !.unsent = @ - n]

\* `drain_inbox`: each whole request is answered in place ("ping") or waits for the pool.
RECURSIVE Drain(_)
Drain(c) ==
    IF c.turn = 0 \/ c.unsent >= Backlog \/ c.inbox < Frame THEN {c}
    ELSE LET rest == [c EXCEPT !.inbox = @ - Frame, !.turn = @ - 1]
         IN Drain([Send(rest, 1) EXCEPT !.done = @ + 1, !.made = @ + 1])
            \cup Drain([rest EXCEPT !.waiting = @ + 1, !.new = @ + 1])

\* `Client::read` takes what has arrived, until its turn is over or the inbox could hold the
\* longest request. The requests here stand for long and short ones, so it may stop at one.
RECURSIVE TakeIn(_)
TakeIn(c) ==
    IF c.turn = 0 THEN {c}
    ELSE IF c.arriving = 0 THEN {[c EXCEPT !.ended = closed, !.turn = @ - 1]}
    ELSE LET n == Min(c.arriving, Frame)
             r == [c EXCEPT !.inbox = @ + n, !.arriving = @ - n, !.turn = @ - 1]
         IN TakeIn(r) \cup (IF r.inbox >= Frame THEN {r} ELSE {})

\* `Clients::read`: drains before each read, until nothing more comes or its turn is over.
RECURSIVE Read(_)
Read(c) ==
    UNION {IF d.unsent >= Backlog THEN {d}
           ELSE IF d.turn = 0 THEN {[d EXCEPT !.unfinished = TRUE]}
           ELSE IF d.ended THEN {d}
           ELSE UNION {IF r.inbox = d.inbox THEN {r} ELSE Read(r) : r \in TakeIn(d)}
           : d \in Drain(c)}

Want(c) == (IF ~c.ended /\ c.unsent < Backlog THEN {"read"} ELSE {})
           \cup (IF c.unsent > 0 THEN {"write"} ELSE {})

\* What epoll finds when it looks at the socket. A socket whose buffer isn't yet empty may
\* or may not count as writable, so this has the fewest events that Linux gives.
Usable(c) == (IF c.arriving > 0 \/ closed THEN {"read"} ELSE {})
             \cup (IF c.leaving = 0 THEN {"write"} ELSE {})

\* `settle`: lets the client go, or registers what it wants now. Registering a socket that
\* is ready already puts it on the ready list.
Settled(c, listed) ==
    LET done == c.ended /\ ~c.unfinished /\ c.waiting = 0 /\ c.unsent = 0
        want == Want(c)
    IN /\ gone' = done
       /\ interest' = IF done THEN {} ELSE want
       /\ ready' = IF done \/ want = {} THEN FALSE
                   ELSE IF want = interest THEN listed
                   ELSE want \cap Usable(c) # {}

Becomes(c, listed) ==
    /\ inbox' = c.inbox /\ unsent' = c.unsent /\ waiting' = c.waiting /\ ended' = c.ended
    /\ arriving' = c.arriving /\ leaving' = c.leaving
    /\ answers' = answers + c.done /\ owed' = owed + c.made
    /\ Settled(c, listed)
    /\ unfinished' = (c.unfinished /\ ~gone')

Init ==
    /\ unwritten = Requests * Frame /\ arriving = 0 /\ closed = FALSE
    /\ leaving = 0 /\ received = 0 /\ answers = 0 /\ owed = 0
    /\ inbox = 0 /\ unsent = 0 /\ waiting = 0 /\ ended = FALSE /\ unfinished = FALSE
    /\ interest = {"read"} /\ gone = FALSE /\ ready = FALSE
    /\ working = 0 /\ replies = <<>>

\* The site writes, reads its replies and ends its sending whenever it likes. New bytes give
\* an edge if the daemon watches for them.
SiteWrites ==
    /\ unwritten > 0 /\ arriving < Room
    /\ unwritten' = unwritten - 1 /\ arriving' = arriving + 1
    /\ ready' = (ready \/ "read" \in interest)
    /\ UNCHANGED <<closed, received, leaving, fields, pool, tally>>

SiteCloses ==
    /\ unwritten = 0 /\ ~closed
    /\ closed' = TRUE
    /\ ready' = (ready \/ "read" \in interest)
    /\ UNCHANGED <<unwritten, received, arriving, leaving, fields, pool, tally>>

SiteReads ==
    /\ leaving > 0
    /\ leaving' = leaving - 1 /\ received' = received + 1
    /\ ready' = (ready \/ (leaving' = 0 /\ "write" \in interest))
    /\ UNCHANGED <<unwritten, closed, arriving, fields, pool, tally>>

\* `on_event`
OnEvent ==
    /\ ready /\ ~gone
    /\ LET events == interest \cap Usable(Client)
       IN IF events = {}
          THEN ready' = FALSE /\ UNCHANGED <<site, arriving, leaving, fields, pool, tally>>
          ELSE \E c \in Read(IF "write" \in events THEN Flush(Client) ELSE Client) :
                 /\ Becomes(c, FALSE)
                 /\ working' = working + c.new
                 /\ UNCHANGED <<site, replies>>

\* `carry_on`, after the other clients' events. The event loop doesn't sleep before it.
CarryOn ==
    /\ unfinished
    /\ \E c \in Read([Client EXCEPT !.unfinished = FALSE]) :
          /\ Becomes(c, ready)
          /\ working' = working + c.new
          /\ UNCHANGED <<site, replies>>

\* A pool worker, or the reload thread
Work ==
    /\ working > 0
    /\ working' = working - 1
    /\ \E units \in {1, 2} : replies' = Append(replies, units)
    /\ UNCHANGED <<site, arriving, leaving, fields, ready, tally>>

\* `deliver`, one reply at a time. `send` never leaves less unsent, so it can't make room for
\* a request that waits in the inbox.
Deliver ==
    /\ replies # <<>>
    /\ replies' = Tail(replies)
    /\ IF gone
       THEN UNCHANGED <<site, arriving, leaving, fields, ready, working, tally>>
       ELSE /\ Becomes([Send(Client, Head(replies)) EXCEPT !.waiting = @ - 1,
                        !.done = 1, !.made = Head(replies)], ready)
            /\ UNCHANGED <<site, working>>

Finished == gone /\ replies = <<>> /\ leaving = 0 /\ UNCHANGED vars

Next == SiteWrites \/ SiteCloses \/ SiteReads \/ OnEvent \/ CarryOn \/ Work \/ Deliver \/ Finished

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ inbox \in 0..Requests * Frame /\ unsent \in Nat /\ waiting \in 0..Requests
    /\ arriving \in 0..Room /\ leaving \in 0..Room
    /\ interest \subseteq {"read", "write"} /\ unfinished \in BOOLEAN

NothingStranded ==
    ~gone => /\ unsent < Backlog /\ ~unfinished => inbox < Frame
             /\ interest = Want(Client)

WaitingCounted == ~gone => waiting = working + Len(replies)

DaemonIdle == ~ready /\ ~unfinished /\ working = 0 /\ replies = <<>>

NothingLost ==
    DaemonIdle /\ closed /\ leaving = 0 =>
      /\ gone /\ ended
      /\ arriving = 0 /\ inbox = 0 /\ unsent = 0
      /\ answers = Requests /\ received = owed

=============================================================================
