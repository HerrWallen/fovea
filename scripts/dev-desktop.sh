#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -d "$HOME/.cargo/bin" ]]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "Fel: Rust/cargo hittades inte i PATH." >&2
  echo "Installera Rust (https://rustup.rs) eller lägg till \$HOME/.cargo/bin i PATH för att bygga datorappen." >&2
  exit 1
fi

MODE="debug"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --release)
      MODE="release"
      shift
      ;;
    --live)
      MODE="live"
      shift
      ;;
    -h|--help)
      echo "Användning: bash scripts/dev-desktop.sh [--release | --live]"
      echo "  (standard)  Bygger snabb debug-kopia av Fovea Dev.app och öppnar den"
      echo "  --release   Bygger release-kopia av Fovea Dev.app och öppnar den"
      echo "  --live      Startar Vite + Tauri dev-fönster med hot-reload"
      exit 0
      ;;
    *)
      echo "Okänd flagga: $1" >&2
      exit 1
      ;;
  esac
done

# Säkerställ att desktop-beroenden och en enkel testmapp (dev-data) finns
if [[ ! -d "$ROOT_DIR/desktop/node_modules" ]]; then
  echo "Installerar desktop-beroenden…"
  npm --prefix desktop install
fi

DATA_DIR="$ROOT_DIR/dev-data"
mkdir -p "$DATA_DIR"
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

DEV_CONFIG="src-tauri/tauri.dev-copy.conf.json"

echo ""
echo "Fovea Dev använder egen isolerad inställningsmapp:"
echo "  ~/Library/Application Support/se.dingus.fovea.dev/"
echo "Tips: välj $DATA_DIR som Huvudmapp vid test."
echo ""

cd "$ROOT_DIR/desktop"
TAURI_BIN="$ROOT_DIR/desktop/node_modules/.bin/tauri"

if [[ "$MODE" == "live" ]]; then
  exec "$TAURI_BIN" dev --config "$DEV_CONFIG"
elif [[ "$MODE" == "release" ]]; then
  echo "Bygger Fovea Dev.app (release)…"
  "$TAURI_BIN" build --bundles app --config "$DEV_CONFIG"
  APP_PATH="$ROOT_DIR/desktop/src-tauri/target/release/bundle/macos/Fovea Dev.app"
else
  echo "Bygger Fovea Dev.app (debug)…"
  "$TAURI_BIN" build --debug --bundles app --config "$DEV_CONFIG"
  APP_PATH="$ROOT_DIR/desktop/src-tauri/target/debug/bundle/macos/Fovea Dev.app"
fi

echo "Startar ${APP_PATH}…"
open -n "$APP_PATH"
