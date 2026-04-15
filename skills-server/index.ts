/**
 * Universal Credit Skills — MCP Server
 *
 * Exposes all three credit skills as MCP tools so any agent
 * (Claude, GPT, custom) can call them without importing TypeScript.
 *
 * Tools exposed:
 *   - skill_get_underwriting    → request AI credit approval
 *   - skill_execute_claim       → claim credit on-chain
 *   - skill_settle_x402_invoice → auto-handle HTTP 402 payments
 *
 * Usage in claude_desktop_config.json or any MCP client:
 * {
 *   "mcpServers": {
 *     "universal-credit": {
 *       "command": "node",
 *       "args": ["/path/to/universal-credit-protocol/skills-server/dist/index.js"],
 *       "env": {
 *         "X_LAYER_RPC": "https://rpc.xlayer.tech",
 *         "VAULT_ADDRESS": "0x...",
 *         "AGENT_PRIVATE_KEY": "0x..."
 *       }
 *     }
 *   }
 * }
 *
 * Or via npx (after npm publish):
 *   "command": "npx",
 *   "args": ["universal-credit-skills"]
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import chalk from "chalk";
import dotenv from "dotenv";

import { skillGetUnderwriting } from "../skills/skill_get_underwriting/index.js";
import { skillExecuteClaim }    from "../skills/skill_execute_claim/index.js";
import {
  skillSettleX402Invoice,
  parseX402Response,
}                               from "../skills/skill_settle_x402_invoice/index.js";
import { validateAddress }      from "../judge/src/validation.js";

dotenv.config();

// ─── Runtime config (passed via env, no hardcoded addresses) ─────────────────

const RPC_URL       = process.env.X_LAYER_RPC      ?? "https://rpc.xlayer.tech";
const AGENT_KEY     = process.env.AGENT_PRIVATE_KEY ?? "";
const JUDGE_MCP_URL = process.env.JUDGE_MCP_URL     ?? "";

// ─── Judge caller ─────────────────────────────────────────────────────────────

/**
 * Calls the Judge MCP server to get a signed underwriting approval.
 * Supports two modes:
 *   1. HTTP JSON-RPC mode (if JUDGE_MCP_URL is set)
 *   2. Direct mode: calls judge server process via fetch
 */
async function callJudge(
  borrower: string,
  vault: string,
  amount: string
): Promise<string> {
  if (!JUDGE_MCP_URL) {
    throw new Error(
      "JUDGE_MCP_URL not set. The skills server needs to reach the Judge MCP server. " +
      "Set JUDGE_MCP_URL=http://localhost:3001 in your .env"
    );
  }

  const res = await fetch(JUDGE_MCP_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "underwrite_credit",
        arguments: {
          borrower_address: borrower,
          vault_address:    vault,
          requested_amount: amount,
        },
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Judge MCP HTTP error: ${res.status} ${res.statusText}`);
  }

  const json = await res.json() as {
    result?: { content?: Array<{ type: string; text: string }> };
    error?: { message: string };
  };

  if (json.error) throw new Error(`Judge error: ${json.error.message}`);

  const content = json.result?.content?.[0];
  if (!content || content.type !== "text") {
    throw new Error("Judge returned unexpected response format");
  }

  return content.text;
}

// ─── Payment executor (used by x402 skill) ───────────────────────────────────

async function executePayment(
  payeeAddress: string,
  amount: bigint,
  assetAddress: string,
  signerKey: string,
  rpcUrl: string
): Promise<string> {
  const { ethers } = await import("ethers");

  validateAddress(payeeAddress, "payee");
  validateAddress(assetAddress, "asset");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet   = new ethers.Wallet(signerKey, provider);

  const erc20 = new ethers.Contract(
    assetAddress,
    [
      "function transfer(address to, uint256 amount) returns (bool)",
      "function approve(address spender, uint256 amount) returns (bool)",
    ],
    wallet
  );

  const tx = await erc20.transfer(payeeAddress, amount);
  const receipt = await tx.wait(1, 60_000);

  if (!receipt || receipt.status !== 1) {
    throw new Error(`Payment tx reverted: ${tx.hash}`);
  }

  return tx.hash as string;
}

// ─── MCP Server ───────────────────────────────────────────────────────────────

const server = new McpServer({
  name:    "universal-credit-skills",
  version: "1.0.0",
});

console.error(chalk.bold.green("[SKILLS-SERVER] Universal Credit Skills MCP Server starting..."));
console.error(chalk.green(`[SKILLS-SERVER] RPC: ${RPC_URL}`));

// ─── Tool 1: skill_get_underwriting ──────────────────────────────────────────

server.tool(
  "skill_get_underwriting",
  [
    "Request AI-powered credit underwriting for an autonomous agent.",
    "The Judge AI fetches the borrower's on-chain history, scores their risk,",
    "and returns a cryptographically signed approval (or rejection).",
    "The signature is used directly in skill_execute_claim.",
    "",
    "vault_address is always a runtime parameter — no hardcoded addresses.",
  ].join("\n"),
  {
    borrower_address: z.string().describe("EVM address of the agent requesting credit"),
    vault_address:    z.string().describe("Address of the UniversalCreditVault to draw from"),
    requested_amount: z.string().describe("Credit amount in asset smallest units (e.g. '5000000' = 5 USDT)"),
  },
  async ({ borrower_address, vault_address, requested_amount }) => {
    console.error(chalk.cyan("[SKILL][underwriting]"), `borrower=${borrower_address} vault=${vault_address} amount=${requested_amount}`);

    try {
      const result = await skillGetUnderwriting(
        {
          borrowerAddress:  borrower_address,
          vaultAddress:     vault_address,
          requestedAmount:  BigInt(requested_amount),
        },
        callJudge,
        RPC_URL
      );

      return {
        content: [{
          type: "text",
          text: JSON.stringify(result, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v
          ),
        }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red("[SKILL][underwriting] ERROR:"), msg);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
        isError: true,
      };
    }
  }
);

// ─── Tool 2: skill_execute_claim ─────────────────────────────────────────────

server.tool(
  "skill_execute_claim",
  [
    "Execute a claimCredit() transaction on-chain against any compliant UniversalCreditVault.",
    "Requires a valid Judge signature from skill_get_underwriting.",
    "Polls for confirmation with exponential backoff — handles X Layer delays (up to 60s).",
    "",
    "Returns: { success, transactionHash, receipt, newDebt }",
  ].join("\n"),
  {
    vault_address: z.string().describe("Address of the UniversalCreditVault"),
    amount:        z.string().describe("Approved credit amount from Judge (in asset smallest units)"),
    score:         z.number().int().min(0).max(100).describe("Risk score from Judge (0–100)"),
    signature:     z.string().describe("65-byte hex signature from Judge"),
    agent_key:     z.string().optional().describe("Agent private key override (uses AGENT_PRIVATE_KEY env if omitted)"),
  },
  async ({ vault_address, amount, score, signature, agent_key }) => {
    console.error(chalk.cyan("[SKILL][claim]"), `vault=${vault_address} amount=${amount} score=${score}`);

    const key = agent_key ?? AGENT_KEY;
    if (!key) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: "No agent key: set AGENT_PRIVATE_KEY env or pass agent_key" }) }],
        isError: true,
      };
    }

    try {
      const result = await skillExecuteClaim(
        {
          vaultAddress: vault_address,
          amount:       BigInt(amount),
          score,
          signature,
        },
        key,
        RPC_URL
      );

      return {
        content: [{
          type: "text",
          text: JSON.stringify(result, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v
          ),
        }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red("[SKILL][claim] ERROR:"), msg);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
        isError: true,
      };
    }
  }
);

// ─── Tool 3: skill_settle_x402_invoice ───────────────────────────────────────

server.tool(
  "skill_settle_x402_invoice",
  [
    "Meta-skill: intercept an HTTP 402 Payment Required error and settle it automatically.",
    "",
    "Flow:",
    "  1. Check agent's current asset balance",
    "  2. If insufficient → request underwriting from Judge",
    "  3. Claim credit on-chain",
    "  4. Execute the payment",
    "",
    "Zero-balance agents can pay invoices by drawing on their credit line.",
    "Repayment happens automatically via RevenueRouter as revenue arrives.",
    "",
    "Returns: { success, fundingSource, creditClaimed, paymentTxHash, claimTxHash }",
  ].join("\n"),
  {
    url:           z.string().describe("URL or payee address that returned 402"),
    amount:        z.string().describe("Invoice amount in asset smallest units"),
    asset_address: z.string().describe("ERC20 token address for payment"),
    vault_address: z.string().describe("UniversalCreditVault to draw credit from"),
    agent_address: z.string().describe("The agent's EVM address"),
    agent_key:     z.string().optional().describe("Agent private key override (uses AGENT_PRIVATE_KEY env if omitted)"),
  },
  async ({ url, amount, asset_address, vault_address, agent_address, agent_key }) => {
    console.error(chalk.cyan("[SKILL][x402]"), `url=${url} amount=${amount} agent=${agent_address}`);

    const key = agent_key ?? AGENT_KEY;
    if (!key) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: "No agent key: set AGENT_PRIVATE_KEY env or pass agent_key" }) }],
        isError: true,
      };
    }

    try {
      const result = await skillSettleX402Invoice(
        {
          url,
          amount:       BigInt(amount),
          asset:        asset_address,
          vaultAddress: vault_address,
          agentAddress: agent_address,
          currentBalance: 0n, // skill checks live balance internally
        },
        key,
        callJudge,
        executePayment,
        RPC_URL
      );

      return {
        content: [{
          type: "text",
          text: JSON.stringify(result, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v
          ),
        }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red("[SKILL][x402] ERROR:"), msg);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
        isError: true,
      };
    }
  }
);

// ─── Tool 4: skill_check_credit_status ───────────────────────────────────────

server.tool(
  "skill_check_credit_status",
  "Check an agent's current debt, available credit, and nonce on any vault.",
  {
    agent_address: z.string().describe("EVM address of the agent"),
    vault_address: z.string().describe("Address of the UniversalCreditVault"),
  },
  async ({ agent_address, vault_address }) => {
    const { ethers } = await import("ethers");

    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const vault = new ethers.Contract(vault_address, [
      "function debt(address) view returns (uint256)",
      "function availableCredit(address) view returns (uint256)",
      "function nextNonce(address) view returns (uint256)",
      "function creditCeiling() view returns (uint256)",
      "function asset() view returns (address)",
    ], provider);

    try {
      const [debt, available, nonce, ceiling, assetAddr] = await Promise.all([
        vault.debt(agent_address),
        vault.availableCredit(agent_address),
        vault.nextNonce(agent_address),
        vault.creditCeiling(),
        vault.asset(),
      ]);

      const status = {
        agentAddress:    agent_address,
        vaultAddress:    vault_address,
        assetAddress:    assetAddr,
        outstandingDebt: debt.toString(),
        availableCredit: available.toString(),
        creditCeiling:   ceiling.toString(),
        nextNonce:       nonce.toString(),
        debtFree:        debt === 0n,
      };

      console.error(chalk.cyan("[SKILL][status]"), `debt=${debt} available=${available}`);

      return {
        content: [{ type: "text", text: JSON.stringify(status) }],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
        isError: true,
      };
    }
  }
);

// ─── Start ────────────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(chalk.bold.green("[SKILLS-SERVER] Ready — 4 tools available"));
console.error(chalk.green("[SKILLS-SERVER] skill_get_underwriting | skill_execute_claim | skill_settle_x402_invoice | skill_check_credit_status"));
