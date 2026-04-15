/**
 * skill_get_underwriting
 *
 * Vault-agnostic underwriting skill.
 * Calls the Judge MCP server to perform AI risk analysis and obtain a
 * cryptographically signed credit approval.
 *
 * Accepts vault_address as a runtime parameter — no hardcoded addresses.
 */

import { ethers } from "ethers";
import chalk from "chalk";
import type {
  UnderwritingRequest,
  JudgeResponse,
  JudgeApproval,
} from "../../judge/src/types.js";
import { validateAddress } from "../../judge/src/validation.js";

const TAG = chalk.cyan("[SKILL-EXECUTION][underwriting]");

// ─── Vault ABI fragments ──────────────────────────────────────────────────────

const VAULT_ABI = [
  "function nextNonce(address borrower) view returns (uint256)",
  "function availableCredit(address borrower) view returns (uint256)",
  "function debt(address borrower) view returns (uint256)",
  "function creditCeiling() view returns (uint256)",
  "function minScore() view returns (uint256)",
];

// ─── Types ────────────────────────────────────────────────────────────────────

export interface UnderwritingResult {
  status: "approved" | "rejected";
  approval?: JudgeApproval;
  score: number;
  approvedAmount: bigint;
  reason?: string;
  flags?: string[];
}

// ─── Main skill function ──────────────────────────────────────────────────────

/**
 * Request AI underwriting for a credit draw-down.
 *
 * @param request.borrowerAddress  - Agent's EVM address
 * @param request.vaultAddress     - Target vault (vault-agnostic)
 * @param request.requestedAmount  - Desired credit in asset's smallest unit
 * @param judgeUnderwrite          - Function that calls the Judge MCP tool
 *                                   (injected for testability)
 */
export async function skillGetUnderwriting(
  request: UnderwritingRequest,
  judgeUnderwrite: (
    borrower: string,
    vault: string,
    amount: string
  ) => Promise<string>,
  rpcUrl: string = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech"
): Promise<UnderwritingResult> {
  const { borrowerAddress, vaultAddress, requestedAmount } = request;

  console.log(TAG, `Starting underwriting for ${chalk.yellow(borrowerAddress)}`);
  console.log(TAG, `vault=${vaultAddress} requested=${requestedAmount}`);

  // ── Input validation ───────────────────────────────────────────────────────
  validateAddress(borrowerAddress, "borrower");
  validateAddress(vaultAddress, "vault");

  if (requestedAmount <= 0n) {
    throw new Error(`${TAG} requestedAmount must be > 0`);
  }

  // ── Pre-flight: check existing debt ───────────────────────────────────────
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const vault = new ethers.Contract(vaultAddress, VAULT_ABI, provider);

  let existingDebt = 0n;
  let availableCredit = requestedAmount;

  try {
    existingDebt = await vault.debt(borrowerAddress);
    availableCredit = await vault.availableCredit(borrowerAddress);

    console.log(TAG, `Pre-flight: existingDebt=${existingDebt} availableCredit=${availableCredit}`);

    if (existingDebt > 0n) {
      console.log(
        chalk.yellow(TAG),
        `Agent has outstanding debt: ${existingDebt}. Checking headroom...`
      );
    }

    if (availableCredit === 0n) {
      console.log(chalk.red(TAG), "No credit headroom available — repay first");
      return {
        status: "rejected",
        score: 0,
        approvedAmount: 0n,
        reason: "Credit ceiling reached. Repay outstanding debt before requesting more.",
        flags: ["ceiling_reached"],
      };
    }

    // Cap request to available headroom to avoid ceiling errors
    const effectiveRequest =
      requestedAmount > availableCredit ? availableCredit : requestedAmount;

    if (effectiveRequest < requestedAmount) {
      console.log(
        chalk.yellow(TAG),
        `Request capped to available credit: ${effectiveRequest} (requested ${requestedAmount})`
      );
    }

    // ── Call Judge ─────────────────────────────────────────────────────────
    console.log(TAG, "Calling Judge AI underwriter...");

    const rawResponse = await judgeUnderwrite(
      borrowerAddress,
      vaultAddress,
      effectiveRequest.toString()
    );

    const judgeResponse: JudgeResponse = JSON.parse(rawResponse);

    // ── Handle response ────────────────────────────────────────────────────
    if (judgeResponse.status === "rejected") {
      console.log(
        chalk.red(TAG),
        `REJECTED: score=${judgeResponse.score} reason="${judgeResponse.reason}"`
      );
      return {
        status: "rejected",
        score: judgeResponse.score,
        approvedAmount: 0n,
        reason: judgeResponse.reason,
        flags: judgeResponse.flags,
      };
    }

    // Approved
    console.log(
      chalk.green(TAG),
      `APPROVED: amount=${judgeResponse.amount} score=${judgeResponse.score}`
    );
    console.log(TAG, `signature: ${judgeResponse.signature.slice(0, 22)}...`);
    console.log(TAG, `expires: ${new Date(judgeResponse.expiresAt * 1_000).toISOString()}`);

    return {
      status: "approved",
      approval: judgeResponse,
      score: judgeResponse.score,
      approvedAmount: BigInt(judgeResponse.amount),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(chalk.red(TAG), `Error during underwriting: ${msg}`);
    throw err;
  }
}
