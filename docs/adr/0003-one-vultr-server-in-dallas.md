# Host the pilot in Dallas behind Cloudflare

**Planned.** The [rehearsal box](../agents/server.md#the-rehearsal-box) uses the pilot target of 2 CPUs and 4 GB. See the measurements in decision [164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md). The server has yet to launch.

The pilot will run on one Vultr server in Dallas, with Cloudflare in front. A central region can serve the planned US audience, and long-running imports can share the machine with the site and database. The initial choice of size depended on import and search workloads.

## Considered Options

Vercel’s function time limits conflicted with the imports and the database would need separate hosting. The initial 2 vCPU, 4 GB estimate left little headroom for the three workloads together.
