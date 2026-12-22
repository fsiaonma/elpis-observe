#!/bin/sh
# Invoke from the Observe root: sh sdd/part2-agent-observability/qa.sh npm test
set -eu
cd "$(dirname "$0")/../.."
base="$PWD/node_modules/.cache/observe-qa"
mkdir -p "$base"
if [ -z "${OBSERVE_QA_ID:-}" ]; then
  QA=$(mktemp -d "$base/run.XXXXXXXX")
else
  case "$OBSERVE_QA_ID" in *[!a-zA-Z0-9_-]*) exit 2;; esac
  QA="$base/$OBSERVE_QA_ID"
  mkdir -p "$QA"
fi
export QA HOST=127.0.0.1 DATABASE_PATH="$QA/observe.db" OBSERVE_ALLOWED_LOCAL_ROOTS="$QA/rag" \
  ELPIS_RAG_DATA_DIR="$QA/rag" DASHBOARD_DIR="$PWD/dashboard/dist" TMPDIR="$QA/tmp"
mkdir -p "$TMPDIR" "$ELPIS_RAG_DATA_DIR"
PORT=$(node -e 'const s=require("net").createServer();s.listen(Number(process.env.QA_PORT)||0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
export PORT
echo "QA=$QA http://$HOST:$PORT" >&2
exec "$@"
