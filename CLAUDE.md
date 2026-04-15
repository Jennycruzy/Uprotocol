# Universal Credit Protocol — Agent Guide

**"Visa for Autonomous AI Agents on X Layer"**

This project is an AI-native undercollateralized credit protocol built on X Layer (OKX's EVM L2, chain ID 196). Agents earn credit lines based on on-chain reputation scored by an AI underwriter (Judge MCP server).

---

## OKX OnchainOS Skills

This agent is wired to the full OKX OnchainOS skill set via the `onchainos` MCP server (13 skills, 70+ features). Use these skills for any wallet, market, DeFi, or transaction operation.

### Installed Skills

| Skill | MCP Server | Use When |
|-------|-----------|----------|
| `okx-agentic-wallet` | `onchainos` | Check balances, send tokens, query tx history, sign messages, call contracts on X Layer |
| `okx-wallet-portfolio` | `onchainos` | Get multi-chain holdings and PnL for any address |
| `okx-onchain-gateway` | `onchainos` | Estimate gas, simulate txs, broadcast signed transactions on X Layer |
| `okx-x402-payment` | `onchainos` | Sign x402 payment authorizations (EIP-3009) for payment-gated APIs |
| `okx-dex-swap` | `onchainos` | Swap tokens via OKX DEX aggregator (500+ liquidity sources) |
| `okx-dex-market` | `onchainos` | Token prices, charts, wallet PnL analysis |
| `okx-dex-token` | `onchainos` | Token search, liquidity pools, holder analysis |
| `okx-dex-signal` | `onchainos` | Smart money / whale activity tracking |
| `okx-dex-trenches` | `onchainos` | Meme token scanning |
| `okx-security` | `onchainos` | Token risk assessment, tx safety scan, phishing detection |
| `okx-defi-invest` | `onchainos` | DeFi product discovery, staking, yield farming |
| `okx-audit-log` | `onchainos` | Command history and activity export |
| `okx-dex-ws` | `onchainos` | Real-time WebSocket monitoring |

### Protocol-Specific Skills

| Skill | MCP Server | Use When |
|-------|-----------|----------|
| `underwrite_credit` | `universal-credit-judge` | Request AI credit approval with ECDSA signature |
| `verify_signature` | `universal-credit-judge` | Verify a Judge-issued approval offline |
| `get_borrower_info` | `universal-credit-judge` | Fetch on-chain X Layer history for a borrower |
| `skill_get_underwriting` | `universal-credit-skills` | Full vault-agnostic underwriting skill |
| `skill_execute_claim` | `universal-credit-skills` | Execute `claimCredit()` on-chain with backoff polling |
| `skill_settle_x402_invoice` | `universal-credit-skills` | Auto-settle HTTP 402 invoices using balance or credit |
| `skill_check_credit_status` | `universal-credit-skills` | Check debt, available credit, nonce on any vault |

---

## OnchainOS Plugin Store

This project uses or aligns with the following plugins from `https://web3.okx.com/onchainos/plugins`:

- **`okx-buildx-hackathon-agent-track`** — X Layer hackathon track (OKX Build X Season 2). This protocol is a hackathon entry competing for the 60K USDT prize pool.
- **`aave-v3-plugin`** / **`morpho-plugin`** / **`compound-v3-plugin`** — Reference lending/borrowing implementations. The `UniversalCreditVault` is this protocol's native lending primitive on X Layer.

---

## Skill Usage Patterns

### Pattern 1 — Check agent balance before requesting credit

```
1. onchainos wallet balance --chain xlayer          ← okx-agentic-wallet
2. If balance < invoice_amount:
   skill_get_underwriting(shortfall)                ← universal-credit-skills
   skill_execute_claim(approval)                    ← universal-credit-skills
```

### Pattern 2 — Settle an HTTP 402 payment (full flow)

```
1. onchainos payment x402-pay <payload>             ← okx-x402-payment (sign only)
   OR
   skill_settle_x402_invoice(url, amount, asset,    ← universal-credit-skills
     vault, agentAddress)                             (full: balance check → credit → pay)
```

### Pattern 3 — Broadcast a pre-signed transaction

```
1. onchainos gateway gas --chain xlayer             ← okx-onchain-gateway
2. onchainos gateway simulate <tx>                  ← okx-onchain-gateway (dry-run)
3. onchainos gateway broadcast <signed_tx>          ← okx-onchain-gateway
```

### Pattern 4 — Validate a new token/vault before interacting

```
1. onchainos security token-scan --token <addr>     ← okx-security
2. onchainos gateway simulate <tx>                  ← okx-onchain-gateway
```

### Pattern 5 — Swap tokens to acquire USDT for payment

```
1. onchaulos portfolio balance --address <agent>    ← okx-wallet-portfolio
2. onchainos swap quote --from <token> --to usdt    ← okx-dex-swap
3. onchainos swap execute ...                       ← okx-dex-swap
```

---

## Network

- **Chain**: X Layer Mainnet (`xlayer`, chain ID 196)
- **RPC**: `https://xlayerrpc.okx.com` (set in `.env` as `X_LAYER_RPC`)
- **USDT**: `0x1E4a5963aBFD975d8c9021ce480b42188849D41d`

When using `onchainos` commands, always pass `--chain xlayer` unless otherwise specified.

---

## Key Environment Variables

| Variable | Purpose |
|----------|---------|
| `AGENT_PRIVATE_KEY` | Agent wallet — signs `claimCredit()` txs, passed to onchainos as `EVM_PRIVATE_KEY` |
| `JUDGE_PRIVATE_KEY` | Judge wallet — signs credit approvals (off-chain only, never touches funds) |
| `JUDGE_ADDRESS` | Judge's public address, stored in vault constructor |
| `ANTHROPIC_API_KEY` | Powers Claude risk analysis in Judge. Falls back to heuristic without it. |
| `OKLINK_API_KEY` | OKLink explorer API — fetches borrower tx history for underwriting |
| `OKX_API_KEY` | OKX developer portal key — required for onchainos wallet/swap/DeFi skills |
| `X_LAYER_RPC` | X Layer RPC endpoint (default: `https://xlayerrpc.okx.com`) |
| `VAULT_ADDRESS` | Deployed `UniversalCreditVault` address (set after `npm run deploy`) |

---

## Architecture

```
AI Agent
   │
   ├─ onchainos MCP (OKX OnchainOS)
   │     ├─ okx-agentic-wallet      → balance, send, history
   │     ├─ okx-onchain-gateway     → gas, simulate, broadcast
   │     ├─ okx-x402-payment        → x402 signing (EIP-3009)
   │     ├─ okx-dex-swap            → token swaps
   │     ├─ okx-security            → token/tx risk scan
   │     └─ okx-defi-invest         → DeFi products
   │
   ├─ universal-credit-judge MCP
   │     └─ underwrite_credit       → AI credit approval + ECDSA sig
   │
   └─ universal-credit-skills MCP
         ├─ skill_get_underwriting  → pre-flight check → Judge → approval
         ├─ skill_execute_claim     → claimCredit() on-chain
         ├─ skill_settle_x402_invoice → full 402 auto-settlement
         └─ skill_check_credit_status → debt / available credit
```

---

## Running the Servers

```bash
# Judge AI Underwriter
npm run judge:dev

# Skills MCP Server
npm run skills:dev

# onchainos MCP (OKX skills) — starts automatically via .mcp.json
# onchainos mcp
```

---

## Onchainos Login

To enable wallet/swap/DeFi skills, log in once:

```bash
onchainos wallet login            # email OTP flow
onchainos wallet verify <otp>
onchainos wallet status           # verify logged in
```

Or set `EVM_PRIVATE_KEY` in env for local signing without login (payment skill).
