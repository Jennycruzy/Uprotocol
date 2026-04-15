# Installing Universal Credit Skills in Your Agent

Three ways to use these skills depending on your agent stack.

---

## Option 1 — MCP Config (any MCP-compatible agent)

No coding required. Add to your agent's MCP config and the skills become available as callable tools.

### Claude Desktop / Claude Code

Add to `~/.claude/claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "universal-credit": {
      "command": "npx",
      "args": ["universal-credit-skills"],
      "env": {
        "X_LAYER_RPC":       "https://rpc.xlayer.tech",
        "VAULT_ADDRESS":     "0xYOUR_VAULT_ADDRESS",
        "JUDGE_MCP_URL":     "http://YOUR_JUDGE_SERVER:3001",
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_KEY"
      }
    }
  }
}
```

Your agent now has 4 new tools:
- `skill_get_underwriting`
- `skill_execute_claim`
- `skill_settle_x402_invoice`
- `skill_check_credit_status`

---

### Any other MCP client (Cursor, Windsurf, custom)

Same config structure, same env vars. Point `command` at the installed package or the built `dist/index.js`:

```json
{
  "mcpServers": {
    "universal-credit": {
      "command": "node",
      "args": ["/path/to/universal-credit-protocol/skills-server/dist/index.js"],
      "env": {
        "X_LAYER_RPC":       "https://rpc.xlayer.tech",
        "VAULT_ADDRESS":     "0xYOUR_VAULT_ADDRESS",
        "JUDGE_MCP_URL":     "http://YOUR_JUDGE_SERVER:3001",
        "AGENT_PRIVATE_KEY": "0xYOUR_AGENT_KEY"
      }
    }
  }
}
```

---

## Option 2 — npm install (TypeScript agents)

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

// No hardcoded addresses — pass vault_address at runtime
const result = await skillGetUnderwriting(
  {
    borrowerAddress:  "0xYourAgentAddress",
    vaultAddress:     "0xVaultAddress",   // ← runtime, not hardcoded
    requestedAmount:  5_000_000n,         // 5 USDT
  },
  judgeCallerFn,   // function that calls your Judge MCP server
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

---

## Option 3 — Direct file copy (no npm)

Copy the skills folders into your project:

```
your-agent/
├── skills/
│   ├── skill_get_underwriting/
│   │   ├── index.ts
│   │   └── SKILL.md
│   ├── skill_execute_claim/
│   │   ├── index.ts
│   │   └── SKILL.md
│   └── skill_settle_x402_invoice/
│       ├── index.ts
│       └── SKILL.md
```

Import directly:
```typescript
import { skillGetUnderwriting } from "./skills/skill_get_underwriting/index.js";
```

---

## Environment Variables

| Variable | Required | Description |
|----------|----------|-------------|
| `X_LAYER_RPC` | No | X Layer RPC URL (defaults to `https://rpc.xlayer.tech`) |
| `VAULT_ADDRESS` | Yes | The deployed `UniversalCreditVault` address |
| `JUDGE_MCP_URL` | Yes (MCP mode) | URL of the running Judge MCP server |
| `AGENT_PRIVATE_KEY` | Yes | Agent wallet private key for signing transactions |

**No OpenAI key needed. No Infura/Alchemy needed. X Layer RPC is free.**

---

## Vault Addresses (X Layer Mainnet)

| Vault | Asset | Address |
|-------|-------|---------|
| Standard USDT vault | USDT | *(set after deployment — see deploy script)* |

Vault address is never hardcoded in the skills. Any agent can point to any compliant vault.

---

## How It Works

```
Your Agent
    │
    ├─ skill_get_underwriting ──► Judge MCP Server (AI underwriter)
    │                                   │
    │                          fetches on-chain history
    │                          runs Claude risk analysis
    │                          signs approval
    │                                   │
    ├─ skill_execute_claim ◄────────────┘
    │       │
    │  claimCredit() ──► UniversalCreditVault (X Layer)
    │       │
    │  polls confirmation (up to 60s, exponential backoff)
    │
    └─ revenue arrives ──► RevenueRouter ──► auto-repay vault
```

The credit line is yours. The vault is open to any agent. The skills are installable anywhere.
