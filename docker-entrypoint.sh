#!/bin/sh
# Seeds an empty data folder with the example projects, then starts the API.
set -e

data="${DATA_DIR:-/data}"
set -- "$data"/*.sqlite
if [ ! -e "$1" ]; then
  echo "No projects in $data. Copying the example projects."
  cp /app/examples/*.sqlite "$data"/
fi

exec node --import tsx src/server.ts
