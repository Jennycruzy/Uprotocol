#!/usr/bin/env bash
set -euo pipefail

# ──────────────────────────────────────────────────────────────────────
# VPS Setup Script — Universal Credit Protocol
#
# Tested on: Ubuntu 22.04+, Debian 12+
# Run as: bash scripts/setup-vps.sh
# ──────────────────────────────────────────────────────────────────────

echo "═══════════════════════════════════════════════════════════"
echo "  Universal Credit Protocol — VPS Setup"
echo "═══════════════════════════════════════════════════════════"

# ── 1. Node.js 20+ ───────────────────────────────────────────────────
if ! command -v node &>/dev/null || [[ $(node -v | cut -d. -f1 | tr -d v) -lt 20 ]]; then
  echo "[SETUP] Installing Node.js 20..."
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
else
  echo "[SETUP] Node.js $(node -v) already installed"
fi

# ── 2. Foundry (Solidity compiler + toolchain) ───────────────────────
if ! command -v forge &>/dev/null; then
  echo "[SETUP] Installing Foundry..."
  curl -L https://foundry.paradigm.xyz | bash
  export PATH="$HOME/.foundry/bin:$PATH"
  foundryup
else
  echo "[SETUP] Foundry $(forge --version | head -1) already installed"
fi

# ── 3. Project dependencies ──────────────────────────────────────────
echo "[SETUP] Installing npm dependencies..."
npm install

# ── 4. Install OpenZeppelin contracts for Foundry ────────────────────
echo "[SETUP] Installing OpenZeppelin contracts..."
cd contracts
if [ ! -d "lib/openzeppelin-contracts" ]; then
  forge install OpenZeppelin/openzeppelin-contracts --no-commit
fi
cd ..

# ── 5. Create .env from template if not exists ───────────────────────
if [ ! -f .env ]; then
  cp .env.example .env
  echo ""
  echo "[SETUP] Created .env from template."
  echo "[SETUP] >>> EDIT .env NOW with your private keys <<<"
  echo ""
else
  echo "[SETUP] .env already exists — skipping"
fi

# ── 5. Install onchainos (OKX OnchainOS skills CLI) ──────────────────
echo "[SETUP] Installing onchainos (OKX OnchainOS skills)..."
curl -fsSL https://raw.githubusercontent.com/okx/onchainos-skills/main/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
echo "[SETUP] onchainos $(onchainos --version 2>/dev/null || echo 'installed') ready"

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  Setup complete. Next steps:"
echo ""
echo "  1. Edit .env with your keys (already has deployed addresses)"
echo "  2. npm run seed             (deposit USDT into vault)"
echo "  3. npm run judge:build && npm run skills:build"
echo "  4. bash scripts/start.sh   (run all services)"
echo "═══════════════════════════════════════════════════════════"
