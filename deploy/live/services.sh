#!/usr/bin/env bash
set -euo pipefail
case ${1:-} in
  install)
    app=/opt/localcardboard/current/apps/api
    search_bin=$app/searchd/target/release/lcb-search
    site=/var/lib/lcb/search.lcb-snap.bin
    test -e /var/lib/lcb/photon/current
    [[ -f /etc/lcb/database.env && ! -L /etc/lcb/database.env && -s /etc/lcb/database.env ]]
    test -x "$search_bin"
    test -f "$app/dist/db/publish-search.mjs"
    test -f "$app/dist/tools/searchd-snapshot.mjs"
    test "$(stat -c %u /etc/lcb/database.env)" = 0
    (( (8#$(stat -c %a /etc/lcb/database.env) & 077) == 0 )) || exit 1
    install -m 644 -o postgres -g postgres \
      /opt/localcardboard/current/deploy/live/postgresql-localcardboard.conf \
      /etc/postgresql/18/main/conf.d/localcardboard.conf
    systemctl restart postgresql@18-main.service
    install -d -m 700 -o lcb /var/lib/lcb
    # Bootstrap or repair the snapshot when none exists yet or the existing file fails
    # validation with the candidate lcb-search binary. Healthy reinstalls reuse the
    # existing snapshot and let lcb-search-publish.service formally confirm or update it
    # under its advisory lock after lcb-searchd starts.
    if [[ ! -f "$site" || -L "$site" ]] \
      || ! runuser -u lcb -- "$search_bin" check --snapshot "$site" >/dev/null 2>&1; then
      candidate=/var/lib/lcb/.install.lcb-snap.bin.$$
      trap 'rm -f "$candidate" "$candidate.lock" "$candidate".tmp.*' EXIT
      rm -f "$candidate" "$candidate.lock" "$candidate".tmp.*
      systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
        -p EnvironmentFile=/etc/lcb/database.env -p EnvironmentFile=-/etc/lcb/database-publish.env \
        -p WorkingDirectory="$app" \
        /usr/local/bin/node dist/tools/searchd-snapshot.mjs --out "$candidate"
      runuser -u lcb -- "$search_bin" check --snapshot "$candidate" >/dev/null
      runuser -u lcb -- flock "$site.lock" mv -fT "$candidate" "$site"
      rm -f "$candidate.lock" "$candidate".tmp.*
      trap - EXIT
    fi
    install -m 644 /opt/localcardboard/current/deploy/live/lcb-* /etc/systemd/system/
    systemctl daemon-reload
    # Enable all units before stopping lcb-searchd so an enable failure (e.g. a masked
    # timer) cannot leave a healthy daemon stopped. Then activate the supporting units,
    # replace lcb-searchd (stop before start clears /run/lcb/search.sock despite
    # RuntimeDirectoryPreserve=restart so the socket wait only passes once the new binary
    # is listening), and restart lcb-player-api independently so a failure in one does not
    # skip submitting the others.
    systemctl enable \
      lcb-searchd.service \
      lcb-photon.service \
      lcb-player-api.service \
      lcb-search-publish.timer \
      lcb-nightly-imports.timer \
      lcb-stock-alerts.timer \
      lcb-watchdog.timer \
      lcb-backup.timer
    unit_status=0
    run_unit() {
      local rc=0
      "$@" || rc=$?
      if (( rc != 0 && unit_status == 0 )); then
        unit_status=$rc
      fi
    }
    run_unit systemctl start \
      lcb-photon.service \
      lcb-search-publish.timer \
      lcb-nightly-imports.timer \
      lcb-stock-alerts.timer \
      lcb-watchdog.timer \
      lcb-backup.timer
    run_unit systemctl stop lcb-searchd.service
    run_unit systemctl start lcb-searchd.service
    run_unit systemctl restart lcb-player-api.service
    if (( unit_status != 0 )); then
      exit "$unit_status"
    fi
    timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.05; done'
    curl -qfsS --noproxy '*' --max-time 8 --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:2322/status
    systemctl start lcb-search-publish.service
    ;;
  refresh-search)
    exec 8>>/var/lib/lcb/release.lock
    flock -n 8
    app=/opt/localcardboard/current/apps/api
    test -f "$app/dist/db/publish-search.mjs"
    site=/var/lib/lcb/search.lcb-snap.bin
    next=/var/lib/lcb/next.lcb-snap.bin
    rm -f "$next" /run/lcb/next.sock
    trap 'systemctl stop lcb-searchd-next || true' EXIT
    systemd-run --collect --unit=lcb-searchd-next -p User=lcb -p UMask=0077 \
      "$app/searchd/target/release/lcb-search" serve \
      --snapshot "${START:-$site}" --socket /run/lcb/next.sock --threads 1
    timeout 10 bash -c 'until test -S /run/lcb/next.sock; do sleep 0.05; done'
    publish_out=$(systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
      -p EnvironmentFile=/etc/lcb/database.env -p EnvironmentFile=-/etc/lcb/database-publish.env \
      -p Environment=LCB_SEARCH_SOCKET=/run/lcb/next.sock \
      -p WorkingDirectory="$app" \
      /usr/local/bin/node dist/db/publish-search.mjs --out "$next" --socket /run/lcb/next.sock)
    printf '%s\n' "$publish_out"
    printf '%s\n' "$publish_out" \
      | jq -es 'select(length == 1) | .[0] | select(.status == "published" or .status == "idle")' >/dev/null
    runuser -u lcb -- flock "$site.lock" mv "$next" "$site"
    systemctl stop lcb-searchd.service
    systemctl start lcb-searchd.service
    timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.05; done'
    systemctl restart lcb-player-api.service
    systemctl start lcb-search-publish.service
    ;;
  build-places)
    install -d -m 700 -o lcb /var/lib/lcb /var/lib/lcb/photon
    app=/opt/localcardboard/current/apps/api
    if [[ -f "$app/dist/tools/places-index.mjs" ]]; then
      places_cmd=(/usr/local/bin/node dist/tools/places-index.mjs)
    else
      places_cmd=(/usr/local/bin/node --import tsx src/tools/places-index.ts)
    fi
    systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
      -p WorkingDirectory="$app" \
      "${places_cmd[@]}" --out /var/lib/lcb/photon
    exit 0
    ;;
  inspect)
    runuser -u postgres -- psql -X -c "
      SELECT name, setting, unit, source, sourcefile, pending_restart
      FROM pg_settings
      WHERE name IN ('jit', 'maintenance_work_mem', 'shared_buffers', 'work_mem')
      ORDER BY name;
    "
    exit 0
    ;;
  *)
    echo "Usage: $0 {build-places|install|refresh-search|inspect}" >&2
    exit 2
    ;;
esac
curl -qfsS --noproxy '*' --max-time 8 --retry 6 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:3000/api/health | jq -es 'select(length == 1) | .[0] | select(.ok == true and .searches == "daemon")'
