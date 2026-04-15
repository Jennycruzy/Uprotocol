# Universal Credit Protocol

**"Visa for Autonomous AI Agents on X Layer"**

A production-ready, decentralized credit protocol that allows zero-balance AI agents to secure undercollateralized credit lines through AI meta-underwriting. Built on X Layer (EVM) using the OKX Onchain OS framework.

Any developer can add a credit layer to their agent by installing one npm package or adding one MCP config block. No hardcoded addresses. No OpenAI key. No Infura.

---

## New Agentic Skills Introduced on X Layer

This protocol ships **7 net-new MCP tools** — the first undercollateralized credit primitives on X Layer — giving any AI agent the ability to request, receive, and repay credit without human intervention.

### Judge MCP Server — `universal-credit-judge`

| Tool | What It Does |
|------|-------------|
| `underwrite_credit` | Fetches the agent's full X Layer on-chain history, runs Claude AI risk analysis, and returns an ECDSA-signed credit approval (score + limit + nonce) |
| `verify_signature` | Verifies any Judge-issued approval offline — no RPC call required |
| `get_borrower_info` | Pulls complete transaction history for any address on X Layer mainnet |

### Skills MCP Server — `universal-credit-skills`

| Skill | What It Does |
|-------|-------------|
| `skill_get_underwriting` | Pre-flight debt check → calls Judge → returns signed approval ready for on-chain claim |
| `skill_execute_claim` | Gas-estimates, submits `claimCredit()` on-chain, and polls for confirmation with exponential backoff |
| `skill_settle_x402_invoice` | Full HTTP 402 auto-settlement in one call: balance check → underwrite if needed → claim → pay |
| `skill_check_credit_status` | Returns outstanding debt, available credit, credit ceiling, and next nonce for any agent |

All 7 tools are installable by any MCP-compatible agent (Claude, GPT-4o, Cursor, custom) with a single config block. See [Installing Skills in Your Agent](#installing-skills-in-your-agent).

**Deployed on X Layer Mainnet (chain ID 196):**
- `UniversalCreditVault`: [`0x157EdfdF007a046C2BCd48C059A554c7f0Ddff06`](https://www.oklink.com/xlayer/address/0x157EdfdF007a046C2BCd48C059A554c7f0Ddff06)
- `RevenueRouter`: [`0xC9bF75F4c0950bC5c53538A12Dc172C13a274dBe`](https://www.oklink.com/xlayer/address/0xC9bF75F4c0950bC5c53538A12Dc172C13a274dBe)

---

## Table of Contents

- [How It Works](#how-it-works)
- [Architecture](#architecture)
- [Deliverables](#deliverables)
- [Folder Structure](#folder-structure)
- [Keys & Infrastructure Required](#keys--infrastructure-required)
- [VPS Setup](#vps-setup)
- [Step-by-Step Deploy Guide](#step-by-step-deploy-guide)
- [Installing Skills in Your Agent](#installing-skills-in-your-agent)
- [Smart Contracts](#smart-contracts)
- [Judge AI Underwriter](#judge-ai-underwriter)
- [Skills Reference](#skills-reference)
- [Cryptographic Bridge](#cryptographic-bridge)
- [Testing Your Agent](#testing-your-agent)
- [X Layer Network Info](#x-layer-network-info)
- [Security Considerations](#security-considerations)
- [License](#license)

---

## How It Works

A zero-balance AI agent encounters an HTTP 402 (payment required). Instead of failing, it:

1. Calls the **Judge MCP server** — an AI underwriter that fetches its on-chain history and scores its risk
2. Receives a **cryptographically signed approval** if score passes
3. Calls `claimCredit()` on the **UniversalCreditVault** on-chain
4. Receives USDT and completes the payment
5. As revenue arrives, the **RevenueRouter** automatically routes a % back to repay the vault

No collateral. No KYC. Pure on-chain reputation + AI judgment.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                      UNIVERSAL CREDIT PROTOCOL                           │
│                                                                          │
│  ┌────────────────────┐     ┌──────────────────────┐                    │
│  │   AI Agent         │────▶│ skill_settle         │                    │
│  │   (Smart Account)  │     │ _x402_invoice        │                    │
│  └────────────────────┘     └──────────┬───────────┘                    │
│                                        │ HTTP 402 detected               │
│                             ┌──────────▼───────────┐                    │
│                             │ skill_get            │                    │
│                             │ _underwriting        │                    │
│                             └──────────┬───────────┘                    │
│                                        │                                 │
│                             ┌──────────▼───────────┐                    │
│                             │ Judge MCP Server     │◀── Claude Sonnet   │
│                             │ (AI Underwriter)     │    (Risk Analysis) │
│                             └──────────┬───────────┘                    │
│                                        │ signed approval                 │
│                             ┌──────────▼───────────┐                    │
│                             │ skill_execute        │                    │
│                             │ _claim               │                    │
│                             └──────────┬───────────┘                    │
│                                        │ claimCredit()                   │
│  ┌────────────────────┐     ┌──────────▼───────────┐                    │
│  │  RevenueRouter     │────▶│ UniversalCreditVault │                    │
│  │  (Auto-Repay)      │     │ (ERC4626, X Layer)   │                    │
│  └────────────────────┘     └──────────────────────┘                    │
│                                                                          │
└─────────────────────────────────────────────────────────────────────────┘
```

---

## Deliverables

| # | Component | File | Description |
|---|-----------|------|-------------|
| 1 | UniversalCreditVault | `contracts/UniversalCreditVault.sol` | ERC4626 + ECDSA credit vault |
| 2 | RevenueRouter | `contracts/RevenueRouter.sol` | AA auto-repayment module |
| 3 | Judge MCP Server | `judge/src/index.ts` | AI underwriting engine |
| 4 | Signature verification test | `tests/signature_verification/sig-verify.test.ts` | 6 parity test cases |
| 5 | skill_get_underwriting | `skills/skill_get_underwriting/` | Vault-agnostic underwriting skill |
| 6 | skill_execute_claim | `skills/skill_execute_claim/` | On-chain claim with backoff polling |
| 7 | skill_settle_x402_invoice | `skills/skill_settle_x402_invoice/` | HTTP 402 meta-skill |
| 8 | Skills MCP Server | `skills-server/index.ts` | Installable skills for any agent |
| 9 | Skills npm package | `skills/index.ts` | Public entry point for npm install |
| 10 | Deploy script | `scripts/deploy.ts` | Deploys vault + router, wires them |
| 11 | Seed script | `scripts/seed-vault.ts` | Deposits USDT liquidity into vault |
| 12 | Wallet generator | `scripts/generate-wallets.ts` | Creates Judge, Agent, Deployer keys |
| 13 | Agent test suite | `scripts/test-agent.ts` | 5 real on-chain tests |
| 14 | VPS setup script | `scripts/setup-vps.sh` | Node + Foundry install on Linux |
| 15 | Install guide | `INSTALL.md` | How other agents add these skills |
| 16 | Demo flow logs | `docs/demo-flow.log` | Full example scenario with logs |

---

## Folder Structure

```
universal-credit-protocol/
│
├── contracts/
│   ├── UniversalCreditVault.sol   # ERC4626 + SafeERC20 + ECDSA credit vault
│   ├── RevenueRouter.sol          # Account Abstraction auto-repayment module
│   └── foundry.toml               # Foundry build + X Layer RPC config
│
├── judge/
│   └── src/
│       ├── index.ts               # MCP server (3 tools: underwrite, verify, info)
│       ├── underwriter.ts         # X Layer RPC history fetch + Claude risk scoring
│       ├── signer.ts              # ECDSA signing, lazy-loaded Judge wallet
│       ├── validation.ts          # Standalone validation (no key required to import)
│       └── types.ts               # All TypeScript interfaces
│
├── skills/
│   ├── index.ts                   # npm package barrel export
│   ├── skill_get_underwriting/
│   │   ├── index.ts               # Pre-flight debt check → Judge → signed approval
│   │   └── SKILL.md               # Skill specification
│   ├── skill_execute_claim/
│   │   ├── index.ts               # Gas estimate → submit → exponential backoff poll
│   │   └── SKILL.md               # Skill specification
│   └── skill_settle_x402_invoice/
│       ├── index.ts               # Balance check → underwrite → claim → pay → retry
│       └── SKILL.md               # Skill specification
│
├── skills-server/
│   ├── index.ts                   # MCP server wrapping all 4 skills as tools
│   ├── package.json               # npm publish config (name: universal-credit-skills)
│   └── tsconfig.json
│
├── tests/
│   └── signature_verification/
│       ├── sig-verify.test.ts     # TypeScript ↔ Solidity parity (6 test cases)
│       └── SigVerify.sol          # Solidity ecrecover verification contract
│
├── scripts/
│   ├── generate-wallets.ts        # Generate Judge, Agent, Deployer wallets
│   ├── deploy.ts                  # Deploy contracts + wire vault ↔ router
│   ├── seed-vault.ts              # Deposit USDT into vault (5 USDT default)
│   ├── test-agent.ts              # 5 real on-chain tests
│   └── setup-vps.sh               # Linux VPS bootstrap script
│
├── docs/
│   └── demo-flow.log              # Full example run with chalk log output
│
├── .env.example                   # All environment variables documented
├── .gitignore                     # Excludes .env, node_modules, build artifacts
├── INSTALL.md                     # How other agents install and use these skills
├── package.json
├── tsconfig.json
└── README.md
```

---

## Keys & Infrastructure Required

| Key / Resource | Required | Purpose |
|----------------|----------|---------|
| `JUDGE_PRIVATE_KEY` | Yes | Signs every credit approval. Generate a fresh wallet — never reuse. |
| `AGENT_PRIVATE_KEY` | Yes | The AI agent wallet that calls `claimCredit()` on-chain. |
| `DEPLOYER_PRIVATE_KEY` | Yes | Deploys contracts. Needs OKB for gas. |
| `ANTHROPIC_API_KEY` | Optional | Powers LLM risk analysis. Falls back to heuristic scoring without it. |
| OKB (gas) | Yes | Small amount on Deployer (~0.02 OKB) and Agent (~0.01 OKB). |
| USDT on X Layer | Yes | Vault liquidity. As little as **5 USDT** works for testing. |

**No OpenAI key. No Infura. No Alchemy. X Layer public RPC is free.**

USDT on X Layer mainnet: `0x1E4a5963aBFD975d8c9021ce480b42188849D41d`

---

## VPS Setup

On a fresh Ubuntu 22.04+ VPS:

```bash
# Copy project from Mac to VPS
scp -r ~/universal-credit-protocol user@YOUR_VPS_IP:~/

# SSH in
ssh user@YOUR_VPS_IP
cd universal-credit-protocol

# Install Node.js 20 + Foundry + npm deps
bash scripts/setup-vps.sh
```

The setup script installs:
- Node.js 20
- Foundry (forge compiler)
- All npm dependencies
- OpenZeppelin contracts for Foundry

---

## Step-by-Step Deploy Guide

Follow these in order. Do not skip steps.

### Step 1 — Generate wallets

```bash
npm run wallets
```

Prints three wallets (Deployer, Judge, Agent) with private keys and addresses. Copy them into `.env`.

```bash
cp .env.example .env
nano .env   # or: code .env
```

Fill in:
```
DEPLOYER_PRIVATE_KEY=0x...
JUDGE_PRIVATE_KEY=0x...
JUDGE_ADDRESS=0x...         ← the Judge's ADDRESS (not the key)
AGENT_PRIVATE_KEY=0x...
ASSET_ADDRESS=0x1E4a5963aBFD975d8c9021ce480b42188849D41d
X_LAYER_RPC=https://rpc.xlayer.tech
CHAIN_ID=196
CREDIT_CEILING=5000000      ← 5 USDT
FEE_BPS=50
ON_CHAIN_MIN_SCORE=55
ANTHROPIC_API_KEY=sk-ant-... ← optional
```

### Step 2 — Fund wallets

| Wallet | What to send |
|--------|-------------|
| DEPLOYER | ~0.02 OKB + 5 USDT |
| AGENT | ~0.01 OKB |
| JUDGE | Nothing (signs off-chain only) |

Get OKB from any exchange and bridge to X Layer via the [OKX Bridge](https://www.okx.com/xlayer/bridge).

### Step 3 — Run signature parity test

This MUST pass before deploying. It proves TypeScript and Solidity produce identical hashes.

```bash
npm run test:sig
```

Expected:
```
ALL 6 TESTS PASSED — Cryptographic bridge validated ✓
TypeScript ↔ Solidity signature parity confirmed.
Safe to deploy UniversalCreditVault.
```

If this fails, stop. Do not deploy. Fix the hash packing first.

### Step 4 — Compile contracts

```bash
npm run compile
```

Requires Foundry. Install at [book.getfoundry.sh](https://book.getfoundry.sh/getting-started/installation).

### Step 5 — Deploy contracts

```bash
npm run deploy
```

This deploys `UniversalCreditVault`, deploys `RevenueRouter`, wires them together (`setRevenueRouter` + `setVaultApproval`), and writes the deployed addresses to your `.env`.

Output:
```
[DEPLOY][OK] UniversalCreditVault deployed: 0xVault...
[DEPLOY][OK] RevenueRouter deployed: 0xRouter...
[DEPLOY][OK] RevenueRouter set on vault
[DEPLOY][OK] Vault approved in RevenueRouter
```

### Step 6 — Seed vault with USDT

```bash
npm run seed
```

Deposits 5 USDT into the vault (or your full balance if under 5 USDT). You receive vault shares in return. This is the liquidity agents will draw credit from.

### Step 7 — Run end-to-end agent test

```bash
npm run test:agent
```

Runs 5 real on-chain tests:

| Test | What it proves |
|------|---------------|
| Contract state | Judge address matches, vault has liquidity, router wired |
| Judge underwriting | AI scores risk, signs approval, hash matches `buildMessageHash()` |
| Credit claim | `claimCredit()` confirmed, debt increased, USDT received |
| Repayment | `repay()` confirmed, debt cleared to zero |
| Replay protection | Old signature reverts on reuse (nonce consumed) |

All 5 passing = your agent credit protocol is live.

### Step 8 — Start the servers

Run both MCP servers so agents can connect:

```bash
# Terminal 1 — Judge AI Underwriter
npm run judge:dev

# Terminal 2 — Skills server (what other agents connect to)
npm run skills:dev
```

On a VPS, use `pm2` to keep them running:

```bash
npm install -g pm2
pm2 start "npm run judge:dev"  --name "judge"
pm2 start "npm run skills:dev" --name "skills"
pm2 save
pm2 startup
```

---

## Installing Skills in Your Agent

The skills are designed to be used by **any agent** — not just this one. There are three ways to install them.

### Option 1 — MCP Config (no coding required)

Add one block to your agent's MCP config file. The skills become callable tools instantly.

**For Claude Desktop / Claude Code** — add to `~/.claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "universal-credit": {
      "command": "npx",
      "args": ["universal-credit-skills"],
      "env": {
        "X_LAYER_RPC":       "https://rpc.xlayer.tech",
        "VAULT_ADDRESS":     "0xYOUR_VAULT_ADDRESS",
        "JUDGE_MCP_URL":     "http://YOUR_VPS_IP:3001",
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_KEY"
      }
    }
  }
}
```

**For Cursor, Windsurf, or any MCP client** — same config, point `args` at the built file:

```json
{
  "mcpServers": {
    "universal-credit": {
      "command": "node",
      "args": ["/path/to/universal-credit-protocol/skills-server/dist/index.js"],
      "env": {
        "X_LAYER_RPC":       "https://rpc.xlayer.tech",
        "VAULT_ADDRESS":     "0xYOUR_VAULT_ADDRESS",
        "JUDGE_MCP_URL":     "http://YOUR_VPS_IP:3001",
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_KEY"
      }
    }
  }
}
```

Your agent now has these 4 tools available:

| Tool | What it does |
|------|-------------|
| `skill_get_underwriting` | Request AI credit approval from the Judge |
| `skill_execute_claim` | Execute `claimCredit()` on-chain |
| `skill_settle_x402_invoice` | Auto-handle HTTP 402 payment errors |
| `skill_check_credit_status` | Check debt, available credit, and nonce |

### Option 2 — npm install (TypeScript agents)

```bash
npm install universal-credit-skills ethers
```

```typescript
import {
  skillGetUnderwriting,
  skillExecuteClaim,
  skillSettleX402Invoice,
  withX402Handling,
} from "universal-credit-skills";

// vault_address is always runtime — never hardcoded
const result = await skillGetUnderwriting(
  {
    borrowerAddress:  "0xYourAgentAddress",
    vaultAddress:     "0xVaultAddress",
    requestedAmount:  5_000_000n,          // 5 USDT
  },
  judgeCallerFn,
  "https://rpc.xlayer.tech"
);

if (result.status === "approved") {
  const claim = await skillExecuteClaim(
    {
      vaultAddress: "0xVaultAddress",
      amount:       result.approvedAmount,
      score:        result.score,
      signature:    result.approval!.signature,
    },
    process.env.AGENT_PRIVATE_KEY!
  );
  console.log("Credit claimed:", claim.transactionHash);
}
```

### Option 3 — Direct file copy

Copy the `skills/` folder into your project:

```
your-agent/
└── skills/
    ├── skill_get_underwriting/   index.ts + SKILL.md
    ├── skill_execute_claim/      index.ts + SKILL.md
    └── skill_settle_x402_invoice/ index.ts + SKILL.md
```

```typescript
import { skillGetUnderwriting } from "./skills/skill_get_underwriting/index.js";
```

### Environment Variables for Installed Skills

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `X_LAYER_RPC` | No | `https://rpc.xlayer.tech` | X Layer JSON-RPC endpoint |
| `VAULT_ADDRESS` | Yes | — | Deployed `UniversalCreditVault` address |
| `JUDGE_MCP_URL` | Yes (MCP mode) | — | URL of running Judge MCP server |
| `AGENT_PRIVATE_KEY` | Yes | — | Agent wallet key for signing transactions |

---

## Smart Contracts

### UniversalCreditVault.sol

ERC4626-compliant tokenized vault that extends undercollateralized credit.

**Core function:**

```solidity
function claimCredit(uint256 amount, uint256 score, bytes calldata signature) external
```

Flow:
```
keccak256(abi.encodePacked(borrower, vault, amount, score, nonce))
    ↓
MessageHashUtils.toEthSignedMessageHash()
    ↓
ECDSA.recover(ethSignedHash, signature) == judge  ✓
    ↓
nonces[borrower]++
debt[borrower] += amount
safeTransfer(borrower, amount - fee)
```

**Security properties:**
- `SafeERC20` on all token transfers (USDT-safe)
- `ReentrancyGuard` on all mutating externals
- CEI pattern (Check-Effects-Interactions) — state written before transfer
- Per-borrower nonce increments on every claim — replay impossible
- Debt ceiling enforced on-chain — no over-borrowing
- Strict zero-address checks on all inputs

**Owner functions:**

| Function | Description |
|----------|-------------|
| `setJudge(address)` | Rotate the Judge signing key |
| `setCreditCeiling(uint256)` | Adjust max credit per borrower |
| `setRevenueRouter(address)` | Wire the auto-repayment router |
| `setFeeBps(uint256)` | Set protocol fee (max 10%) |
| `withdrawFees()` | Collect accumulated protocol fees |

### RevenueRouter.sol

Account Abstraction module for automatic debt repayment.

```solidity
function register(address vault, address asset, uint256 repayBps) external
function receiveRevenue(address agent, uint256 amount) external
```

Flow when revenue arrives:
```
receiveRevenue(agent, 10 USDT)
    ↓
repaySlice = 10 USDT × repayBps / 10000
    ↓
actualRepay = min(repaySlice, outstandingDebt)  ← never over-pays
    ↓
forceApprove(vault, actualRepay)
vault.repayFor(agent, actualRepay)
    ↓
safeTransfer(agent, 10 USDT - actualRepay)     ← remainder to agent
```

---

## Judge AI Underwriter

An MCP server that is the AI brain of the credit system.

### Decision matrix

| Scenario | Score | Decision | Approved amount |
|----------|-------|----------|-----------------|
| No history (new agent) | 50 | STARTER | 5 USDT |
| Thin / low activity | 40–54 | STARTER | 5 USDT |
| Moderate activity, low failure | 55–69 | APPROVE (capped) | up to 50 USDT |
| High activity, low failure | 70–100 | APPROVE | up to requested |
| Failure rate > 50% | < 40 | REJECT | 0 |
| No `ANTHROPIC_API_KEY` | — | Heuristic fallback | Works without LLM |

### Risk factors analyzed by Claude

- **Intent** — are transactions purposeful (DeFi, payments, contract calls)?
- **Reliability** — failure rate: < 10% positive, > 30% penalized, > 50% reject
- **Volume** — cumulative OKB/ETH transacted
- **Consistency** — regular cadence vs. erratic bursts
- **Age** — first-seen block number (older = more trusted)

### MCP tools exposed by Judge server

| Tool | Description |
|------|-------------|
| `underwrite_credit` | Full AI underwriting + signed approval |
| `verify_signature` | Offline signature check |
| `get_borrower_info` | Raw on-chain history lookup |

---

## Skills Reference

### skill_get_underwriting

Checks existing debt, caps request to available headroom, calls Judge, returns signed approval.

```typescript
const result = await skillGetUnderwriting(
  {
    borrowerAddress:  "0xAgent...",
    vaultAddress:     "0xVault...",  // runtime, never hardcoded
    requestedAmount:  5_000_000n,    // 5 USDT
  },
  judgeCallerFn,
  "https://rpc.xlayer.tech"
);
// result.status === "approved" | "rejected"
// result.approval.signature  → pass to skill_execute_claim
```

### skill_execute_claim

Submits `claimCredit()` and polls for confirmation with exponential backoff.

```typescript
const claim = await skillExecuteClaim(
  {
    vaultAddress: "0xVault...",
    amount:       5_000_000n,
    score:        80,
    signature:    "0x...65bytes...",
  },
  process.env.AGENT_PRIVATE_KEY!
);
// claim.success === true
// claim.transactionHash
// claim.newDebt
```

**Polling config (X Layer optimised):**

| Setting | Value |
|---------|-------|
| Initial delay | 2s |
| Multiplier | ×2 |
| Max per retry | 16s |
| Total timeout | 60s |

### skill_settle_x402_invoice

Meta-skill. Intercepts HTTP 402 errors and handles them end-to-end.

```typescript
// Wrap any request — 402s are handled automatically
const result = await withX402Handling(
  () => fetch("https://api.premium-data.io/prices"),
  {
    url:          "https://api.premium-data.io/prices",
    asset:        "0xUSDT...",
    vaultAddress: "0xVault...",
    agentAddress: "0xAgent...",
    currentBalance: 0n,
  },
  agentPrivateKey,
  judgeCallerFn,
  paymentExecutor
);
// result.data       → the actual API response
// result.settled    → settlement details (txHash, creditClaimed, etc.)
```

### skill_check_credit_status

Read-only. Check an agent's position on any vault.

```typescript
// Via MCP tool call:
// Input:  { agent_address, vault_address }
// Output: { outstandingDebt, availableCredit, creditCeiling, nextNonce, debtFree }
```

---

## Cryptographic Bridge

The signature scheme is byte-for-byte identical between TypeScript and Solidity. This was the first thing built and tested.

**TypeScript (ethers.js):**
```typescript
// Step 1: pack and hash
const messageHash = ethers.solidityPackedKeccak256(
  ["address", "address", "uint256", "uint256", "uint256"],
  [borrower,  vault,     amount,    score,     nonce]
);

// Step 2: sign with EIP-191 prefix
const signature = await wallet.signMessage(ethers.getBytes(messageHash));
// wallet.signMessage internally prepends "\x19Ethereum Signed Message:\n32"
```

**Solidity:**
```solidity
// Step 1: pack and hash (identical to TypeScript)
bytes32 messageHash = keccak256(
    abi.encodePacked(borrower, address(this), amount, score, currentNonce)
);

// Step 2: apply EIP-191 prefix
bytes32 ethSignedHash = MessageHashUtils.toEthSignedMessageHash(messageHash);

// Step 3: recover and verify
address recovered = ECDSA.recover(ethSignedHash, signature);
if (recovered != judge) revert InvalidSignature();
```

Validated by 6 test cases — including two tamper tests that prove a modified `amount` or `borrower` produces a different recovered address (making forgery impossible):

```bash
npm run test:sig
# ALL 6 TESTS PASSED — Cryptographic bridge validated ✓
```

---

## Testing Your Agent

```bash
npm run test:agent
```

Runs 5 real on-chain tests against your deployed contracts:

| # | Test | Proves |
|---|------|--------|
| 1 | Contract state | Judge address matches key, vault has liquidity, router wired |
| 2 | Judge underwriting | AI scores agent, signs approval, hash matches `buildMessageHash()` on-chain |
| 3 | Credit claim | `claimCredit()` confirmed on-chain, debt increased, USDT received in agent wallet |
| 4 | Repayment | `repay()` confirmed, debt cleared to zero |
| 5 | Replay protection | Reused signature reverts — nonce already consumed on-chain |

All 5 passing means your agent credit protocol is fully operational.

---

## X Layer Network Info

| Property | Value |
|----------|-------|
| Chain ID (mainnet) | 196 |
| Chain ID (testnet) | 195 |
| RPC (mainnet) | `https://rpc.xlayer.tech` |
| RPC (testnet) | `https://testrpc.xlayer.tech` |
| Block explorer | `https://www.oklink.com/xlayer` |
| Native gas token | OKB |
| USDT address | `0x1E4a5963aBFD975d8c9021ce480b42188849D41d` |
| Bridge | `https://www.okx.com/xlayer/bridge` |

---

## Security Considerations

1. **Judge private key** — the most sensitive value. Use a dedicated wallet, not your main wallet. Consider a KMS (AWS KMS, HashiCorp Vault) in production. Rotating it via `setJudge()` requires no redeployment.

2. **Nonce replay** — nonces are stored on-chain and increment on every successful `claimCredit()`. A signature is permanently spent after one use. There is no way to replay it.

3. **Signature expiry** — the Judge sets a 10-minute off-chain expiry. An on-chain deadline parameter can be added to `claimCredit()` for stricter enforcement.

4. **SafeERC20** — all token transfers use `safeTransfer`/`safeTransferFrom`/`forceApprove`. This makes the contracts compatible with non-standard ERC20s like USDT which does not return `bool`.

5. **Vault whitelist** — the `RevenueRouter` only calls `repayFor()` on owner-approved vault addresses. Rogue vault attacks are blocked.

6. **Credit ceiling** — each borrower's total debt is capped at `creditCeiling`. Call `setCreditCeiling()` to tier agents by trust level over time.

7. **No flash loans** — `ReentrancyGuard` + CEI pattern (state written before transfer) eliminates reentrancy vectors.

8. **Validation module** — `judge/src/validation.ts` is separated from `signer.ts`. Agent-side skills import validation without needing `JUDGE_PRIVATE_KEY` in their environment.

---

## Available npm Scripts

| Script | Command | Description |
|--------|---------|-------------|
| `npm run wallets` | `npx tsx scripts/generate-wallets.ts` | Generate Judge, Agent, Deployer wallets |
| `npm run test:sig` | `npx tsx tests/signature_verification/sig-verify.test.ts` | Run 6-case signature parity test |
| `npm run deploy` | `npx tsx scripts/deploy.ts` | Deploy contracts to X Layer |
| `npm run seed` | `npx tsx scripts/seed-vault.ts` | Deposit USDT into vault |
| `npm run test:agent` | `npx tsx scripts/test-agent.ts` | Run 5 real on-chain tests |
| `npm run judge:dev` | `npx tsx judge/src/index.ts` | Start Judge MCP server (dev) |
| `npm run skills:dev` | `npx tsx skills-server/index.ts` | Start Skills MCP server (dev) |
| `npm run compile` | `cd contracts && forge build` | Compile Solidity contracts |

---

## License

MIT
