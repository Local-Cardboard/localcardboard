# Stream bulk files into PostgreSQL staging tables

A complete card file can exceed Node’s maximum string size, and the site shares memory with its imports. Imports stream file rows into PostgreSQL with COPY under a memory cap, then apply staged changes in a transaction. This lets the site keep serving stock while a large file loads.
