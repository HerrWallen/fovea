#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

DO_BUILD=true
DO_OPEN=true
DATA_DIR="${DATA_DIR:-$ROOT_DIR/dev-data}"
PORT="${PORT:-3100}"
DEV_USER="${DEV_USER:-dev}"
DEV_PASS="${DEV_PASS:-dev}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --no-build)
      DO_BUILD=false
      shift
      ;;
    --no-open)
      DO_OPEN=false
      shift
      ;;
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --port)
      PORT="$2"
      shift 2
      ;;
    -h|--help)
      echo "Användning: bash scripts/dev-web.sh [--no-build] [--no-open] [--data-dir <mapp>] [--port <port>]"
      exit 0
      ;;
    *)
      echo "Okänd flagga: $1" >&2
      exit 1
      ;;
  esac
done

mkdir -p "$DATA_DIR"

# Seeda en enkel testmapp + Kanban-bräda om mappen är tom
if [[ -z "$(ls -A "$DATA_DIR" 2>/dev/null || true)" ]]; then
  cat > "$DATA_DIR/Välkommen.md" <<'EOF'
# Välkommen till Fovea Dev

Det här är en separat testmapp (`dev-data/`) skapad för lokal utveckling.
EOF
  mkdir -p "$DATA_DIR/Bräda"
  cat > "$DATA_DIR/Bräda/.kanban.md" <<'EOF'
---
columns:
  - name: Att göra
  - name: Pågår
  - name: Klart
    done: true
---
EOF
fi

if [[ "$DO_BUILD" == true ]]; then
  echo "Bygger Fovea (web + server)…"
  npm run build
fi

SESSION_SECRET="$(openssl rand -hex 32)"
AUTH_PASSWORD_HASH="$(node -e "const b = require('./node_modules/bcryptjs'); console.log(b.hashSync(process.argv[1], 4));" "$DEV_PASS")"
URL="http://127.0.0.1:${PORT}"

echo ""
echo "Startar separat utvecklingskopia av Fovea (webb):"
echo "  URL:      $URL"
echo "  Inlogg:   $DEV_USER / $DEV_PASS"
echo "  Datamapp: $DATA_DIR"
echo "  Avsluta:  Ctrl+C"
echo ""

if [[ "$DO_OPEN" == true ]] && command -v open >/dev/null 2>&1; then
  (sleep 1.2 && open "$URL") >/dev/null 2>&1 &
fi

DATA_DIR="$DATA_DIR" \
PORT="$PORT" \
HOST="127.0.0.1" \
AUTH_USERNAME="$DEV_USER" \
AUTH_PASSWORD_HASH="$AUTH_PASSWORD_HASH" \
SESSION_SECRET="$SESSION_SECRET" \
COOKIE_SECURE="false" \
exec node server/dist/index.js
