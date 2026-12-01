# Host the pilot in Dallas behind Cloudflare

The pilot will run on one Vultr server in Dallas, with Cloudflare in front. A central region can serve the planned US audience, and long-running imports can share the machine with the site and database. The server size is open until the import and search workloads determine it.

## Considered Options

Vercel’s function time limits conflicted with the imports and the database would need separate hosting. The initial 2 vCPU, 4 GB estimate left little headroom for the three workloads together.
