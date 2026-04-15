#!/usr/bin/env bash
# ──────────────────────────────────────────────────────────────────
# Start all Universal Credit Protocol services
# Run: bash scripts/start.sh
# ──────────────────────────────────────────────────────────────────
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -f .env ]; then
  echo "[START] ERROR: .env not found. Copy .env.example and fill in values."
  exit 1
fi

export $(grep -v '^#' .env | xargs)

if [ -z "${VAULT_ADDRESS:-}" ]; then
  echo "[START] ERROR: VAULT_ADDRESS not set. Run npm run deploy first."
  exit 1
fi

echo "═══════════════════════════════════════════════════════════"
echo "  Universal Credit Protocol — Starting Services"
echo "  Vault:  $VAULT_ADDRESS"
echo "  Router: ${REVENUE_ROUTER_ADDRESS:-not set}"
echo "═══════════════════════════════════════════════════════════"

# Build if dist not present
if [ ! -d "judge/dist" ]; then
  echo "[START] Building judge..."
  npm run judge:build
fi
if [ ! -d "skills-server/dist" ]; then
  echo "[START] Building skills-server..."
  npm run skills:build
fi

# Start judge in background
echo "[START] Starting Judge MCP server..."
node judge/dist/index.js &
JUDGE_PID=$!
echo "[START] Judge PID: $JUDGE_PID"

sleep 2

# Start skills server in background
echo "[START] Starting Skills MCP server..."
node skills-server/dist/index.js &
SKILLS_PID=$!
echo "[START] Skills PID: $SKILLS_PID"

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  Services running"
echo "  Judge MCP  PID: $JUDGE_PID  (stdio)"
echo "  Skills MCP PID: $SKILLS_PID (stdio)"
echo ""
echo "  onchainos MCP: run 'onchainos mcp' to start OKX skills"
echo "  Stop all:      kill $JUDGE_PID $SKILLS_PID"
echo "═══════════════════════════════════════════════════════════"

wait
