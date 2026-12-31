#!/usr/bin/env bash
set -euo pipefail
case ${1:-} in
  install)
    test -e /var/lib/lcb/photon/current
    [[ -f /etc/lcb/database.env && ! -L /etc/lcb/database.env && -s /etc/lcb/database.env ]]
    test -x /opt/localcardboard/current/apps/api/searchd/target/release/lcb-search
    test "$(stat -c %u /etc/lcb/database.env)" = 0
    (( (8#$(stat -c %a /etc/lcb/database.env) & 077) == 0 )) || exit 1
    install -m 644 -o postgres -g postgres \
      /opt/localcardboard/current/deploy/live/postgresql-localcardboard.conf \
      /etc/postgresql/18/main/conf.d/localcardboard.conf
    systemctl restart postgresql@18-main.service
    install -d -m 700 -o lcb /var/lib/lcb
    systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p EnvironmentFile=/etc/lcb/database.env \
      -p WorkingDirectory=/opt/localcardboard/current/apps/api \
      /usr/local/bin/node --import tsx src/tools/searchd-snapshot.ts --out /var/lib/lcb/search.lcb-snap.bin
    install -m 644 /opt/localcardboard/current/deploy/live/lcb-* /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now lcb-searchd.service lcb-photon.service lcb-player-api.service lcb-search-publish.timer
    timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.2; done'
    curl -qfsS --noproxy '*' --max-time 8 --retry 30 --retry-delay 1 --retry-connrefused http://127.0.0.1:2322/status
    systemctl start lcb-search-publish.service
    ;;
  refresh-search)
    exec 8>>/var/lib/lcb/release.lock
    flock -n 8
    app=/opt/localcardboard/current/apps/api
    site=/var/lib/lcb/search.lcb-snap.bin
    next=/var/lib/lcb/next.lcb-snap.bin
    rm -f "$next" /run/lcb/next.sock
    trap 'systemctl stop lcb-searchd-next || true' EXIT
    systemd-run --collect --unit=lcb-searchd-next -p User=lcb -p UMask=0077 \
      "$app/searchd/target/release/lcb-search" serve \
      --snapshot "${START:-$site}" --socket /run/lcb/next.sock --threads 1
    timeout 10 bash -c 'until test -S /run/lcb/next.sock; do sleep 0.2; done'
    systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
      -p EnvironmentFile=/etc/lcb/database.env -p Environment=LCB_SEARCH_SOCKET=/run/lcb/next.sock \
      -p WorkingDirectory="$app" \
      /usr/local/bin/node --import tsx src/db/publish-search.ts --out "$next" --socket /run/lcb/next.sock
    runuser -u lcb -- flock "$site.lock" mv "$next" "$site"
    systemctl stop lcb-searchd.service
    systemctl start lcb-searchd.service
    timeout 10 bash -c 'until test -S /run/lcb/search.sock; do sleep 0.2; done'
    systemctl restart lcb-player-api.service
    systemctl start lcb-search-publish.service
    ;;
  build-places)
    install -d -m 700 -o lcb /var/lib/lcb /var/lib/lcb/photon
    systemd-run --wait --pipe --collect -p User=lcb -p PrivateTmp=yes -p UMask=0077 \
      -p WorkingDirectory=/opt/localcardboard/current/apps/api \
      /usr/local/bin/node --import tsx src/tools/places-index.ts --out /var/lib/lcb/photon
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
