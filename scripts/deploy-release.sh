#!/usr/bin/env bash
# Usage: bash deploy-release.sh ARCHIVE EXPECTED_SHA256 RELEASE_ID
# /opt/running-training-tracker/.env must already exist with mode 0600.
set -euo pipefail
if [ "$(id -u)" -ne 0 ] || [ "$#" -ne 3 ]; then
    echo "Run as root: bash deploy-release.sh ARCHIVE EXPECTED_SHA256 RELEASE_ID" >&2
    exit 1
fi
archive=$(realpath "$1")
expected_hash=$2
release_id=$3
if [[ ! "$expected_hash" =~ ^[a-fA-F0-9]{64}$ ]] || [[ ! "$release_id" =~ ^[a-zA-Z0-9-]+$ ]]; then
    echo "Invalid release ID or checksum." >&2
    exit 1
fi
printf '%s  %s\n' "$expected_hash" "$archive" | sha256sum --check --status
base=/opt/running-training-tracker
release="$base/releases/$release_id"
test -f "$base/.env"
test ! -e "$release"
chmod 600 "$base/.env"
install -d -m 0755 "$base/releases" "$release"
install -d -m 0700 -o 1000 -g 1000 "$base/data" "$base/backups"
# Validate paths before extracting. Release archives are built locally and hash-verified.
while IFS= read -r entry; do
    if [[ "$entry" = /* || "$entry" = *../* || "$entry" = ../* || "$entry" = .env || "$entry" = data/* || "$entry" = backups/* ]]; then
        echo "Unexpected archive path: $entry" >&2
        exit 1
    fi
done < <(tar -tzf "$archive")
tar -xzf "$archive" -C "$release" --no-same-owner
ln -s ../../data "$release/data"
ln -s ../../backups "$release/backups"
ln -s ../../.env "$release/.env"
cd "$release"
docker compose config --quiet
previous=""
if [ -L "$base/current" ]; then
    previous=$(readlink -f "$base/current")
    previous_image=$(cd "$previous" && docker compose images -q app)
    if [ -n "$previous_image" ]; then
        docker tag "$previous_image" "running-training-tracker-app:before-$release_id"
    fi
fi
# Build while the old release remains available; stop writes only for backup/switch.
docker compose build app
if [ -n "$previous" ]; then
    (
        cd "$previous"
        docker compose stop app
        trap 'backup_exit=$?; if [ "$backup_exit" -ne 0 ]; then docker compose start app >/dev/null || true; fi; exit "$backup_exit"' EXIT
        docker compose run --rm --no-deps app node scripts/backup.mjs --maintenance /app/backups
    )
fi
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q 'Status: active'; then
    # Insert before existing deny rules; keep SSH and every other rule intact.
    ufw insert 1 allow 80/tcp comment 'Running club certificate validation'
    if ufw status | grep -qE '^443/tcp.*DENY'; then
        ufw --force delete deny 443/tcp
    fi
    ufw insert 2 allow 443/tcp comment 'Running club HTTPS'
fi
docker compose up -d --wait --wait-timeout 120
docker compose exec -T app node -e "fetch('http://127.0.0.1:3000/api/health').then(async r => {if (!r.ok || !(await r.json()).ok) process.exit(1)}).catch(() => process.exit(1))"
ln -s "releases/$release_id" "$base/current.next"
mv -Tf "$base/current.next" "$base/current"
docker compose ps
printf 'Active release: %s\n' "$release_id"
