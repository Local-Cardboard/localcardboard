---
name: win-hunt
description: Use when hunting for performance wins, such as a hidden 10x win, or when asked what is slow without being told where.
---

# win-hunt

Ordinary requests are already fast here, so timing them and following the slowest finds one win and misses the rest.
Past hunts found most of theirs where one input grows, where a loop repeats work, and where the player is sent or
waits for something they don't need. Sweep all of it.

## 1. Keep a ledger

Before you time anything, read the code and write a ledger to a scratch file. It has a row for every request, query and
player action in your area, and for each one a line for every **driver** of its cost:

- each field a caller sends: its length, how many items it lists, the same item repeated with different details, a long
  run of one kind of character, and many wrong values at once
- each table or file it reads: how many shops, stock lines, printings, sets or tags
- how often it happens: per keystroke, card, printing, step or visit

The ledger is done when every handler, and every function that loops over a driver or matches a pattern against one, is
on it. In a large area, give each agent its own rows.

## 2. Sweep each driver

Grow one driver at a time to 10 and 100 times today's size, or to the limit the code enforces, and write the times in
the ledger. Call the function itself with a timer. That takes seconds, needs no server, and shows what an average over
a whole request hides. For a query, count the rows it reads against the rows it returns.

It's a win when:

- the time grows faster than the driver
- one caller can hold up everyone else, for example by blocking the only thread, a shared connection or a worker
- a loop repeats work that gives the same answer each time
- a query reads far more than it returns, or reads everything to learn whether there is one

## 3. Walk through each player action

For each action, write down everything that is requested, computed, sent, loaded and waited for, with its size or time.
Ask of each: does the player need it now, did they already have it, and does anything use it? A no is a win. Do the walk
again on a slow phone, on a slow network, and after leaving and coming back.

## 4. Report

Go back to the ledger after your first big find, because it is no sign that you are done. Finish when every line has a
number or a reason it couldn't be measured. Report every win, small ones too, with the file, the driver, the numbers
and the fix. Then list what you measured and found fine, and what you left unmeasured.
