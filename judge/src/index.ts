/**
 * Judge MCP Server — AI Underwriting Engine
 *
 * Exposes underwriting capabilities as MCP tools:
 *   - underwrite_credit  → full AI analysis + cryptographic approval
 *   - verify_signature   → offline signature check
 *   - get_borrower_info  → on-chain history lookup
 *
 * Run: node dist/index.js (or: npx ts-node src/index.ts)
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import chalk from "chalk";
import dotenv from "dotenv";
import { ethers } from "ethers";

import { fetchBorrowerHistory, analyzeRisk } from "./underwriter.js";
import { signApproval, verifySignature, getJudgeAddress, validateAddress } from "./signer.js";
import type { JudgeResponse } from "./types.js";

dotenv.config();

// ─── Server setup ─────────────────────────────────────────────────────────────

const server = new McpServer({
  name: "judge-underwriter",
  version: "1.0.0",
});

console.error(chalk.bold.green("[AI-JUDGE] Judge MCP Server starting..."));
console.error(chalk.green(`[AI-JUDGE] Judge address: ${getJudgeAddress()}`));

// ─── Tool: underwrite_credit ──────────────────────────────────────────────────

server.tool(
  "underwrite_credit",
  "AI-powered credit underwriting for autonomous agents. Fetches on-chain history, runs LLM risk analysis, and returns a cryptographically signed approval or rejection.",
  {
    borrower_address: z.string().describe("EVM address of the borrowing agent"),
    vault_address:    z.string().describe("Address of the target UniversalCreditVault"),
    requested_amount: z.string().describe("Requested credit amount in asset's smallest unit (e.g. '5000000' for 5 USDT)"),
  },
  async ({ borrower_address, vault_address, requested_amount }) => {
    const tag = chalk.magenta("[AI-JUDGE][SKILL-EXECUTION]");

    try {
      console.error(`${tag} underwrite_credit called`);
      console.error(`${tag} borrower=${borrower_address} vault=${vault_address} amount=${requested_amount}`);

      // ── Input validation ──────────────────────────────────────────────────
      validateAddress(borrower_address, "borrower");
      validateAddress(vault_address, "vault");

      const amount = BigInt(requested_amount);
      if (amount <= 0n) throw new Error("requested_amount must be > 0");

      // ── Fetch nonce from vault contract ───────────────────────────────────
      const provider = new ethers.JsonRpcProvider(
        process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech"
      );

      const vaultAbi = ["function nextNonce(address) view returns (uint256)"];
      const vaultContract = new ethers.Contract(vault_address, vaultAbi, provider);

      let nonce: bigint;
      try {
        nonce = await vaultContract.nextNonce(borrower_address);
        console.error(`${tag} on-chain nonce=${nonce}`);
      } catch {
        console.error(chalk.yellow(`${tag} Could not fetch on-chain nonce (contract not deployed?), defaulting to 0`));
        nonce = 0n;
      }

      // ── Fetch borrower history ────────────────────────────────────────────
      const history = await fetchBorrowerHistory(borrower_address);

      // ── LLM risk analysis ─────────────────────────────────────────────────
      const analysis = await analyzeRisk(history, amount);

      console.error(
        `${tag} Risk analysis: score=${analysis.score} decision=${analysis.decision} ` +
        `approved=${analysis.approvedAmount}`
      );

      // ── Rejection path ────────────────────────────────────────────────────
      if (analysis.decision === "reject") {
        const rejection: JudgeResponse = {
          status: "rejected",
          borrower: borrower_address,
          vault: vault_address,
          requestedAmount: amount,
          reason: analysis.reasoning,
          score: analysis.score,
          flags: analysis.flags,
        };

        console.error(chalk.red(`${tag} REJECTED — score=${analysis.score}`));

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(rejection, (_k, v) =>
                typeof v === "bigint" ? v.toString() : v
              ),
            },
          ],
        };
      }

      // ── Approval path ─────────────────────────────────────────────────────
      const approvedAmount = analysis.approvedAmount;

      const approval = await signApproval(
        borrower_address,
        vault_address,
        approvedAmount,
        analysis.score,
        nonce
      );

      const response: JudgeResponse = {
        status: "approved",
        ...approval,
      };

      console.error(
        chalk.green(`${tag} APPROVED — amount=${approvedAmount} score=${analysis.score} sig=${approval.signature.slice(0, 22)}...`)
      );

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(response, (_k, v) =>
              typeof v === "bigint" ? v.toString() : v
            ),
          },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(chalk.red(`${tag} ERROR: ${msg}`));
      return {
        content: [{ type: "text", text: JSON.stringify({ error: msg }) }],
        isError: true,
      };
    }
  }
);

// ─── Tool: verify_signature ───────────────────────────────────────────────────

server.tool(
  "verify_signature",
  "Verify a Judge-issued credit approval signature offline.",
  {
    borrower_address: z.string(),
    vault_address:    z.string(),
    amount:           z.string(),
    score:            z.number().int().min(0).max(100),
    nonce:            z.string(),
    signature:        z.string().describe("65-byte hex signature"),
  },
  async ({ borrower_address, vault_address, amount, score, nonce, signature }) => {
    const result = verifySignature(
      borrower_address,
      vault_address,
      BigInt(amount),
      score,
      BigInt(nonce),
      signature
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            valid: result.valid,
            recovered: result.recovered,
            judgeAddress: getJudgeAddress(),
          }),
        },
      ],
    };
  }
);

// ─── Tool: get_borrower_info ──────────────────────────────────────────────────

server.tool(
  "get_borrower_info",
  "Fetch on-chain transaction history for a borrower address from X Layer.",
  {
    borrower_address: z.string().describe("EVM address to look up"),
  },
  async ({ borrower_address }) => {
    validateAddress(borrower_address, "borrower");
    const history = await fetchBorrowerHistory(borrower_address);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(history, (_k, v) =>
            typeof v === "bigint" ? v.toString() : v
          ),
        },
      ],
    };
  }
);

// ─── Start server ─────────────────────────────────────────────────────────────

const transport = new StdioServerTransport();
await server.connect(transport);
console.error(chalk.bold.green("[AI-JUDGE] Judge MCP Server ready on stdio"));
