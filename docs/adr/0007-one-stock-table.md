# Put stock from every source behind one interface

Each stock import writes to one table of stock lines matched to Scryfall printings. Search reads a summary by printing and shop, and the card page reads stock through the same stock module. A new import route can then serve both without changing either reader.
