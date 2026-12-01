# Share test modules on Postgres workers

Reloading modules for every test file accounted for about a fifth of the Postgres test run. Its workers share modules and shuffle file order so leaked state can be reproduced with the reported seed. PGlite keeps isolation because sharing modules increased peak memory and caused timeouts there.
