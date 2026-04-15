/**
 * skill_settle_x402_invoice
 *
 * Meta skill: handles HTTP 402 Payment Required errors.
 *
 * Flow:
 *   1. Detect HTTP 402 from any upstream call
 *   2. Check agent's current asset balance
 *   3. If balance insufficient → trigger underwriting → claim credit
 *   4. Complete payment using available funds
 *   5. Resume the original request execution
 *
 * This is the "Visa for AI agents" moment: zero-balance agents can
 * continue operating by drawing on their credit line, then repaying
 * via the RevenueRouter as revenue comes in.
 */

import { ethers } from "ethers";
import chalk from "chalk";
import type { X402InvoiceContext } from "../../judge/src/types.js";
import { skillGetUnderwriting } from "../skill_get_underwriting/index.js";
import { skillExecuteClaim } from "../skill_execute_claim/index.js";
import { validateAddress } from "../../judge/src/validation.js";

const TAG = chalk.magenta("[SKILL-EXECUTION][x402]");

// ─── ERC20 ABI (minimal) ──────────────────────────────────────────────────────

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

// ─── Types ────────────────────────────────────────────────────────────────────

export interface X402SettlementResult {
  success: boolean;
  fundingSource: "existing_balance" | "credit_claimed" | "hybrid";
  creditClaimed?: bigint;
  paymentTxHash?: string;
  claimTxHash?: string;
  error?: string;
}

export interface JudgeCallerFn {
  (borrower: string, vault: string, amount: string): Promise<string>;
}

// ─── Main meta-skill ──────────────────────────────────────────────────────────

/**
 * Detect + settle an x402 invoice, drawing on credit if needed.
 *
 * @param ctx              - Invoice context (amount, asset, vault, agent)
 * @param agentPrivateKey  - Agent signing key
 * @param judgeUnderwrite  - Injected Judge MCP caller
 * @param paymentExecutor  - Injected payment function (sends asset to payee)
 */
export async function skillSettleX402Invoice(
  ctx: X402InvoiceContext,
  agentPrivateKey: string,
  judgeUnderwrite: JudgeCallerFn,
  paymentExecutor: (
    payeeAddress: string,
    amount: bigint,
    assetAddress: string,
    signerKey: string,
    rpcUrl: string
  ) => Promise<string>, // returns txHash
  rpcUrl: string = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech"
): Promise<X402SettlementResult> {
  console.log(TAG, chalk.bold("HTTP 402 detected — initiating settlement"));
  console.log(TAG, `url=${ctx.url} amount=${ctx.amount} asset=${ctx.asset}`);
  console.log(TAG, `vault=${ctx.vaultAddress} agent=${ctx.agentAddress}`);

  // ── Input validation ───────────────────────────────────────────────────────
  validateAddress(ctx.agentAddress, "agent");
  validateAddress(ctx.vaultAddress, "vault");
  validateAddress(ctx.asset, "asset");

  if (ctx.amount <= 0n) {
    return { success: false, fundingSource: "existing_balance", error: "Invoice amount must be > 0" };
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const assetContract = new ethers.Contract(ctx.asset, ERC20_ABI, provider);

  // ── Step 1: Check current balance ─────────────────────────────────────────
  const currentBalance = await assetContract.balanceOf(ctx.agentAddress);
  console.log(TAG, `Agent balance: ${currentBalance} | Invoice: ${ctx.amount}`);

  let fundingSource: X402SettlementResult["fundingSource"] = "existing_balance";
  let creditClaimed: bigint | undefined;
  let claimTxHash: string | undefined;

  // ── Step 2: Determine if credit is needed ─────────────────────────────────
  if (currentBalance >= ctx.amount) {
    console.log(chalk.green(TAG), "Sufficient balance — paying directly");
    fundingSource = "existing_balance";
  } else {
    const shortfall = ctx.amount - currentBalance;
    console.log(
      chalk.yellow(TAG),
      `Insufficient balance. Shortfall: ${shortfall}. Triggering credit claim...`
    );

    fundingSource = currentBalance > 0n ? "hybrid" : "credit_claimed";

    // ── Step 3: Request underwriting ─────────────────────────────────────────
    console.log(TAG, "Requesting AI underwriting...");

    const underwritingResult = await skillGetUnderwriting(
      {
        borrowerAddress:  ctx.agentAddress,
        vaultAddress:     ctx.vaultAddress,
        requestedAmount:  shortfall,
      },
      judgeUnderwrite,
      rpcUrl
    );

    if (underwritingResult.status === "rejected") {
      console.error(
        chalk.red(TAG),
        `Underwriting rejected: ${underwritingResult.reason}`
      );
      return {
        success: false,
        fundingSource,
        error: `Credit rejected: ${underwritingResult.reason}`,
      };
    }

    if (!underwritingResult.approval) {
      return { success: false, fundingSource, error: "No approval returned from Judge" };
    }

    // ── Step 4: Execute credit claim ──────────────────────────────────────────
    console.log(TAG, `Claiming credit: ${underwritingResult.approvedAmount}...`);

    const claimResult = await skillExecuteClaim(
      {
        vaultAddress: ctx.vaultAddress,
        amount:       underwritingResult.approvedAmount,
        score:        underwritingResult.score,
        signature:    underwritingResult.approval.signature,
      },
      agentPrivateKey,
      rpcUrl
    );

    if (!claimResult.success) {
      console.error(chalk.red(TAG), `Credit claim failed: ${claimResult.error}`);
      return {
        success: false,
        fundingSource,
        claimTxHash: claimResult.transactionHash,
        error: `Credit claim failed: ${claimResult.error}`,
      };
    }

    creditClaimed = underwritingResult.approvedAmount;
    claimTxHash = claimResult.transactionHash;
    console.log(
      chalk.green(TAG),
      `Credit claimed: ${creditClaimed} tx=${claimTxHash?.slice(0, 22)}...`
    );

    // Verify post-claim balance covers the invoice
    const postClaimBalance = await assetContract.balanceOf(ctx.agentAddress);
    if (postClaimBalance < ctx.amount) {
      return {
        success: false,
        fundingSource,
        creditClaimed,
        claimTxHash,
        error: `Post-claim balance ${postClaimBalance} still insufficient for invoice ${ctx.amount}`,
      };
    }
  }

  // ── Step 5: Execute payment ────────────────────────────────────────────────
  console.log(TAG, `Executing payment of ${ctx.amount} to service...`);

  let paymentTxHash: string;
  try {
    paymentTxHash = await paymentExecutor(
      ctx.url,       // payee / service endpoint
      ctx.amount,
      ctx.asset,
      agentPrivateKey,
      rpcUrl
    );
    console.log(chalk.green(TAG), `Payment submitted: ${paymentTxHash.slice(0, 22)}...`);
  } catch (err) {
    return {
      success: false,
      fundingSource,
      creditClaimed,
      claimTxHash,
      error: `Payment failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // ── Done ───────────────────────────────────────────────────────────────────
  console.log(chalk.green.bold(TAG), "x402 invoice settled successfully ✓");
  console.log(TAG, `fundingSource=${fundingSource} creditClaimed=${creditClaimed ?? 0n}`);

  return {
    success: true,
    fundingSource,
    creditClaimed,
    claimTxHash,
    paymentTxHash,
  };
}

// ─── HTTP 402 detection helper ────────────────────────────────────────────────

export interface Http402Details {
  is402: boolean;
  amount?: bigint;
  asset?: string;
  payTo?: string;
  description?: string;
}

/**
 * Parse HTTP 402 response headers/body to extract payment requirements.
 * Supports the emerging x402 payment protocol standard.
 */
export function parseX402Response(
  status: number,
  headers: Record<string, string>,
  body?: string
): Http402Details {
  if (status !== 402) return { is402: false };

  // x402 standard headers
  const paymentRequired = headers["x-payment-required"] ?? headers["payment-required"];
  const acceptedPayment = headers["x-accepts-payment"] ?? headers["accepts-payment"];

  if (!paymentRequired && !acceptedPayment && !body) {
    return { is402: true }; // 402 but no payment details
  }

  // Try parsing body as JSON (x402 protocol)
  if (body) {
    try {
      const parsed = JSON.parse(body);
      return {
        is402: true,
        amount: parsed.amount ? BigInt(parsed.amount) : undefined,
        asset:  parsed.asset ?? parsed.token ?? undefined,
        payTo:  parsed.payTo ?? parsed.recipient ?? undefined,
        description: parsed.description,
      };
    } catch {
      // Non-JSON body
    }
  }

  return { is402: true };
}

/**
 * Wrap any async operation; intercept 402 errors and settle automatically.
 */
export async function withX402Handling<T>(
  operation: () => Promise<{ status: number; headers: Record<string, string>; body?: string; data?: T }>,
  ctx: Omit<X402InvoiceContext, "amount">,
  agentPrivateKey: string,
  judgeUnderwrite: JudgeCallerFn,
  paymentExecutor: Parameters<typeof skillSettleX402Invoice>[3],
  rpcUrl?: string
): Promise<{ data?: T; settled?: X402SettlementResult }> {
  const response = await operation();

  if (response.status !== 402) {
    return { data: response.data };
  }

  console.log(TAG, "402 intercepted — parsing payment requirements");
  const paymentDetails = parseX402Response(
    response.status,
    response.headers,
    response.body
  );

  if (!paymentDetails.amount) {
    throw new Error("HTTP 402: could not parse required payment amount from response");
  }

  const fullCtx: X402InvoiceContext = {
    ...ctx,
    amount: paymentDetails.amount,
  };

  const settlement = await skillSettleX402Invoice(
    fullCtx,
    agentPrivateKey,
    judgeUnderwrite,
    paymentExecutor,
    rpcUrl
  );

  if (!settlement.success) {
    throw new Error(`x402 settlement failed: ${settlement.error}`);
  }

  // Retry original operation after payment
  console.log(TAG, "Retrying original request after payment...");
  const retryResponse = await operation();
  return { data: retryResponse.data, settled: settlement };
}
