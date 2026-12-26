#!/bin/sh
# Saves everything needed to rebuild the server into one folder.
#   ./backup.sh /path/to/backups
# Copy the result off the server, and keep .env somewhere else: without its keys
# the saved logins can't be read.
set -eu
umask 077
mkdir -p "${1:?Say where to put the backup}"
out="$(cd "$1" && pwd)/$(date -u +%Y-%m-%dT%H%M%SZ)"
cd "$(dirname "$0")"
mkdir "$out"
dc="${COMPOSE:-docker compose}"
$dc exec -T postiz-db pg_dump -U postiz -Fc postiz > "$out/postiz.dump"
$dc exec -T temporal-db pg_dump -U temporal -Fc temporal > "$out/temporal.dump"
$dc exec -T gateway node -e '
  const { DatabaseSync } = require("node:sqlite");
  new DatabaseSync("/data/gateway.sqlite").exec("VACUUM INTO \u0027/tmp/backup.sqlite\u0027");
  process.stdout.write(require("node:fs").readFileSync("/tmp/backup.sqlite"));
  require("node:fs").unlinkSync("/tmp/backup.sqlite");' > "$out/gateway.sqlite"
$dc exec -T radicale tar -C /data -cf - . > "$out/radicale.tar"
$dc exec -T postiz tar -C / -cf - uploads > "$out/uploads.tar"
echo "Saved to $out"
