/**
 * skill_execute_claim
 *
 * Executes the on-chain claimCredit() transaction against any compliant
 * UniversalCreditVault, then polls for confirmation with exponential backoff.
 *
 * Handles X Layer confirmation delays (up to 60 seconds) gracefully.
 */

import { ethers } from "ethers";
import chalk from "chalk";
import type { ClaimRequest, TxPollOptions, TxReceipt } from "../../judge/src/types.js";
import { validateAddress } from "../../judge/src/validation.js";

const TAG = chalk.blue("[SKILL-EXECUTION][claim]");

// ─── Contract ABI ─────────────────────────────────────────────────────────────

const VAULT_ABI = [
  "function claimCredit(uint256 amount, uint256 score, bytes calldata signature) external",
  "function debt(address borrower) view returns (uint256)",
  "function nextNonce(address borrower) view returns (uint256)",
];

// ─── Default poll options for X Layer ────────────────────────────────────────

const DEFAULT_POLL_OPTIONS: TxPollOptions = {
  maxWaitMs:         60_000,   // X Layer can be slow — 60s max
  initialBackoffMs:  2_000,
  maxBackoffMs:      16_000,
  backoffMultiplier: 2,
};

// ─── Types ────────────────────────────────────────────────────────────────────

export interface ClaimResult {
  success: boolean;
  transactionHash?: string;
  receipt?: TxReceipt;
  newDebt?: bigint;
  error?: string;
}

// ─── Main skill function ──────────────────────────────────────────────────────

/**
 * Execute a credit claim on-chain and wait for confirmation.
 *
 * @param request         - Claim parameters from skill_get_underwriting
 * @param signerPrivateKey - Agent's private key for signing the tx
 * @param pollOptions     - Override default poll/backoff settings
 */
export async function skillExecuteClaim(
  request: ClaimRequest,
  signerPrivateKey: string,
  rpcUrl: string = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech",
  pollOptions: Partial<TxPollOptions> = {}
): Promise<ClaimResult> {
  const { vaultAddress, amount, score, signature } = request;
  const opts = { ...DEFAULT_POLL_OPTIONS, ...pollOptions };

  console.log(TAG, `Executing claimCredit on vault ${chalk.yellow(vaultAddress)}`);
  console.log(TAG, `amount=${amount} score=${score}`);

  // ── Validation ────────────────────────────────────────────────────────────
  validateAddress(vaultAddress, "vault");
  if (amount <= 0n) throw new Error("amount must be > 0");
  if (score < 0 || score > 100) throw new Error("score must be 0–100");
  if (!signature || !signature.startsWith("0x") || signature.length !== 132) {
    throw new Error(`Invalid signature format: ${signature?.slice(0, 20)}`);
  }

  // ── Provider + signer ─────────────────────────────────────────────────────
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(signerPrivateKey, provider);
  const agentAddress = wallet.address;

  console.log(TAG, `Agent address: ${chalk.yellow(agentAddress)}`);

  // ── Pre-flight: record starting nonce + debt ──────────────────────────────
  const vault = new ethers.Contract(vaultAddress, VAULT_ABI, wallet);

  let preNonce: bigint;
  let preDebt: bigint;

  try {
    preNonce = await vault.nextNonce(agentAddress);
    preDebt = await vault.debt(agentAddress);
    console.log(TAG, `Pre-tx: nonce=${preNonce} debt=${preDebt}`);
  } catch (err) {
    return {
      success: false,
      error: `Failed to read vault state: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  // ── Submit transaction ────────────────────────────────────────────────────
  let txHash: string;
  let tx: ethers.TransactionResponse;

  try {
    console.log(TAG, "Submitting claimCredit() transaction...");

    // Estimate gas with 20% headroom
    let gasEstimate: bigint;
    try {
      gasEstimate = await vault.claimCredit.estimateGas(amount, score, signature);
      gasEstimate = (gasEstimate * 120n) / 100n;
    } catch {
      gasEstimate = 300_000n; // safe fallback
    }

    tx = await vault.claimCredit(amount, score, signature, {
      gasLimit: gasEstimate,
    });

    txHash = tx.hash;
    console.log(chalk.green(TAG), `Transaction submitted: ${chalk.yellow(txHash)}`);
    emitStatusUpdate("submitted", txHash);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(chalk.red(TAG), `Transaction submission failed: ${msg}`);
    return { success: false, error: msg };
  }

  // ── Poll for confirmation ─────────────────────────────────────────────────
  console.log(TAG, `Polling for confirmation (max ${opts.maxWaitMs / 1_000}s)...`);

  const receipt = await pollForConfirmation(
    provider,
    txHash,
    opts
  );

  if (!receipt) {
    return {
      success: false,
      transactionHash: txHash,
      error: `Transaction not confirmed within ${opts.maxWaitMs / 1_000}s`,
    };
  }

  // ── Validate receipt ──────────────────────────────────────────────────────
  if (receipt.status !== 1) {
    console.error(chalk.red(TAG), `Transaction reverted: ${txHash}`);
    return {
      success: false,
      transactionHash: txHash,
      receipt,
      error: "Transaction reverted on-chain",
    };
  }

  // ── Post-tx state check ───────────────────────────────────────────────────
  let newDebt: bigint | undefined;
  try {
    newDebt = await vault.debt(agentAddress);
    const debtIncrease = newDebt - preDebt;
    console.log(
      chalk.green(TAG),
      `Claim confirmed! debtIncrease=${debtIncrease} totalDebt=${newDebt}`
    );
  } catch {
    console.warn(chalk.yellow(TAG), "Could not read post-tx debt");
  }

  emitStatusUpdate("confirmed", txHash, receipt.blockNumber);

  return {
    success: true,
    transactionHash: txHash,
    receipt,
    newDebt,
  };
}

// ─── Polling with exponential backoff ─────────────────────────────────────────

async function pollForConfirmation(
  provider: ethers.JsonRpcProvider,
  txHash: string,
  opts: TxPollOptions
): Promise<TxReceipt | null> {
  const deadline = Date.now() + opts.maxWaitMs;
  let backoff = opts.initialBackoffMs;
  let attempt = 0;

  while (Date.now() < deadline) {
    attempt++;

    try {
      const receipt = await provider.getTransactionReceipt(txHash);

      if (receipt && receipt.blockNumber) {
        const confirmations = await receipt.confirmations();
        console.log(
          TAG,
          `[attempt ${attempt}] Receipt found: block=${receipt.blockNumber} confirmations=${confirmations}`
        );

        return {
          transactionHash: receipt.hash,
          blockNumber: receipt.blockNumber,
          status: receipt.status as 0 | 1,
          gasUsed: receipt.gasUsed,
          confirmations,
        };
      }

      console.log(
        TAG,
        `[attempt ${attempt}] Pending... retry in ${backoff}ms ` +
        `(${Math.round((deadline - Date.now()) / 1_000)}s remaining)`
      );
      emitStatusUpdate("pending", txHash, undefined, attempt);
    } catch (err) {
      console.warn(
        chalk.yellow(TAG),
        `[attempt ${attempt}] RPC error: ${err instanceof Error ? err.message : String(err)}, ` +
        `retrying in ${backoff}ms`
      );
    }

    await sleep(backoff);
    backoff = Math.min(backoff * opts.backoffMultiplier, opts.maxBackoffMs);
  }

  console.error(chalk.red(TAG), `Polling timed out after ${opts.maxWaitMs / 1_000}s`);
  return null;
}

// ─── Status updates ───────────────────────────────────────────────────────────

function emitStatusUpdate(
  status: "submitted" | "pending" | "confirmed" | "failed",
  txHash: string,
  blockNumber?: number,
  attempt?: number
) {
  const statusColors = {
    submitted: chalk.cyan,
    pending:   chalk.yellow,
    confirmed: chalk.green,
    failed:    chalk.red,
  };
  const colorFn = statusColors[status];

  console.log(
    colorFn(`[ON-CHAIN][${status.toUpperCase()}]`),
    `tx=${txHash.slice(0, 22)}...`,
    blockNumber ? `block=${blockNumber}` : "",
    attempt ? `attempt=${attempt}` : ""
  );
}

// ─── Utility ──────────────────────────────────────────────────────────────────

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
