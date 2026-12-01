# Index the flavour name on the stored card

Few printings have a flavour name, but searching each stored card would be expensive and adding a generated column would rewrite the printing table. A partial expression index makes flavour names searchable from the original Scryfall data without that rewrite or a second importer-maintained copy.
