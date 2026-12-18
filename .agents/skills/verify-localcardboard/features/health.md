# Health

The site answers `/api/health` with JSON that says whether Postgres and the search daemon answer, and which path answers searches. It answers 503 when Postgres can't be read, and 200 otherwise. With two readers the site reports each separately. Either can keep searches on the daemon. If neither can answer, Postgres handles searches by default. With fallback off they become unavailable. No proxy or browser may keep the answer.

## Sub-features

- `health-ok` answers 200 with `"ok":true`, `"searches":"daemon"` and every check `ok` when every part is up.
- `health-standby` shows each reader separately when a standby is configured.
- `health-daemon-down` answers 200 with the `daemon` check `failed` and `"searches":"postgres"` when the only daemon does not answer and fallback is on.
- `health-daemon-stale` reports a reachable daemon as `stale` until it serves the verified revision.
- `health-daemon-unused` gives the `daemon` check `unused` when no socket is set.
- `health-postgres-down` answers 503 in under 3 s with the `postgres` check `failed` and `"searches":"unavailable"`. Even the daemon needs Postgres to verify its generation. An unset or empty `DATABASE_URL` gives the same 503.
- `health-kept` keeps one answer for about 5 s and shares it between callers. 50 asks at once all get an answer.
- `health-no-store` answers every request, the 503 too, with `cache-control: no-store`.
- `health-plain` holds no path, pid or error text. Each check has `name`, `status` and nothing else in this version.

## How to get to it (user POV)

- Open `/api/health` on the production site.

## Driving it with lcb-verify

Preconditions:

- `$V launch --daemon`, then `$V web prod`, and `$V doctor` exits 0. Read `<port>` from doctor's `prod site` line.
- The answer is kept for 5 s. Wait 6 s after each change below before you ask again.

- **Every part up.** Run `$V run health -- curl -sS -i http://127.0.0.1:<port>/api/health`. Expect `HTTP/1.1 200 OK`, `cache-control: no-store` and `{"ok":true,"searches":"daemon","checks":[{"name":"postgres","status":"ok"},{"name":"daemon","status":"ok"}]}`.
- **With a standby in the rehearsal box.** [Stop the primary](../../../../docs/agents/server.md#check-the-search-standby). Expect 200, `"ok":false`, `"searches":"daemon"`, a failed `daemon` and an `ok` standby. Bring the primary back and check both readers.
- **Pending import.** Follow the [failed publication and replay](search-daemon.md#check-a-pending-publication) steps. Expect 200 with `"ok":false` and `stale` before the replay, then `ok` after it.
- **Daemon down.** Run `$V daemon stop`, wait 6 s, and run `$V run health-daemon-down -- curl -sS -i http://127.0.0.1:<port>/api/health`. Expect 200, the `daemon` check `failed` and `"searches":"postgres"`. Run `$V daemon start`, wait 6 s, and ask again. Expect every check `ok`.
- **No socket.** Run `$V web start prod LCB_SEARCH_SOCKET=`. Read the port from doctor. Run `$V run health-unused -- curl -qsSi http://127.0.0.1:<port>/api/health`. Expect 200, `"ok":true`, `"searches":"postgres"` and daemon `unused`. Run `$V web start prod` to restore the socket.
- **Postgres down.** Run `$V web start prod DATABASE_URL=postgresql:///lcb_missing`, then `$V run health-postgres-down -- curl -sS -i -w '%{time_total}\n' http://127.0.0.1:<port>/api/health`. Expect `HTTP/1.1 503 Service Unavailable`, the `postgres` check `failed`, `"searches":"unavailable"` and a time under 3 s.
- **No database setting.** Run `$V web start prod DATABASE_URL=`, then `$V run health-no-url -- curl -sS -i http://127.0.0.1:<port>/api/health`. Expect 503 with the health JSON. In both database failure cases, a reachable daemon reads `stale` because health cannot verify its generation.
- **Back up.** Run `$V web start prod`, then ask again. Expect 200.
- **50 at once.** Run `$V run burst -- sh -c "seq 50 | xargs -P 50 -I{} curl -s -o /dev/null -w '%{http_code} %{time_total}\n' http://127.0.0.1:<port>/api/health"`. Expect 50 lines, each `200`.
- **Log.** Run `grep -c '"route":"/api/health"' <run folder>/web.log`. Expect one line for each ask since the last `web start`. Healthy replies show `"late":false`.

## Gotchas

- Health can reuse an open connection even when Postgres refuses new ones. If requests fail while health says `ok`, try opening a fresh session as the site user.
- Time the route only on the production site. The dev site compiles the route on its first request.
- A step that asks within 5 s of the last one gets the kept answer. It shows the state from before the change.
- A reachable daemon with pending work or a different generation gives `stale`. Turn off fallback with `$V web start prod LCB_SEARCH_FALLBACK=off`. With no current daemon expect `"searches":"unavailable"` and status 503 on searches and suggestions. Only a failed Postgres check makes health return 503.
- An invalid fallback, such as `$V web start prod LCB_SEARCH_FALLBACK=of`, makes searches and suggestions answer 503 with `no-store`, `"refusal":"unavailable"` and the message `Search is unavailable right now. Try again later.` while a socket is set. Health then gives the `daemon` check `failed` and `"searches":"unavailable"`. A missing or empty `DATABASE_URL`, a missing database, or a Postgres that refuses the connection gives the same 503. The error line in `web.log` names the setting or the Postgres code. When Postgres fails during the generation check, the warning reports a retry and leaves out the driver's message.
