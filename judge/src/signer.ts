/**
 * Judge Signer
 *
 * Cryptographic signing module for the Judge AI Underwriter.
 * All hash construction mirrors UniversalCreditVault.sol exactly.
 *
 * Hash: keccak256(abi.encodePacked(borrower, vault, amount, score, nonce))
 * Then:  MessageHashUtils.toEthSignedMessageHash  ← ethers signMessage()
 */

import { ethers } from "ethers";
import chalk from "chalk";
import type { JudgeApproval } from "./types.js";
import { validateAddress, validateAmount, validateScore } from "./validation.js";

// Re-export validation so existing imports from signer.ts don't break
export { validateAddress, validateAmount, validateScore } from "./validation.js";

// ─── Config ───────────────────────────────────────────────────────────────────

// Lazy-initialized: the wallet is only needed when signing/verifying,
// not when importing validation helpers.
let _judgeWallet: ethers.Wallet | null = null;

function getJudgeWallet(): ethers.Wallet {
  if (!_judgeWallet) {
    const key = process.env.JUDGE_PRIVATE_KEY;
    if (!key) {
      throw new Error("[AI-JUDGE][SIGNER] JUDGE_PRIVATE_KEY not set in environment");
    }
    _judgeWallet = new ethers.Wallet(key);
  }
  return _judgeWallet;
}

/** Approval window: signatures expire 10 minutes after issuance */
const APPROVAL_WINDOW_MS = 10 * 60 * 1_000;

// ─── Public API ───────────────────────────────────────────────────────────────

export function getJudgeAddress(): string {
  return getJudgeWallet().address;
}

/**
 * Build the packed message hash, identical to Solidity:
 *   keccak256(abi.encodePacked(borrower, vault, amount, score, nonce))
 */
export function buildMessageHash(
  borrower: string,
  vault: string,
  amount: bigint,
  score: bigint,
  nonce: bigint
): string {
  validateAddress(borrower, "borrower");
  validateAddress(vault, "vault");
  validateAmount(amount);
  validateScore(Number(score));

  return ethers.solidityPackedKeccak256(
    ["address", "address", "uint256", "uint256", "uint256"],
    [borrower, vault, amount, score, nonce]
  );
}

/**
 * Sign a credit approval.
 *
 * @param borrower  Address of the borrowing agent
 * @param vault     Address of the target UniversalCreditVault
 * @param amount    Approved draw-down in asset's smallest unit
 * @param score     Risk score (0–100) assigned by the LLM underwriter
 * @param nonce     Current on-chain nonce for this borrower
 */
export async function signApproval(
  borrower: string,
  vault: string,
  amount: bigint,
  score: number,
  nonce: bigint
): Promise<JudgeApproval> {
  console.log(
    chalk.magenta("[AI-JUDGE][SIGNER]"),
    `Signing approval for ${chalk.yellow(borrower)}`
  );
  console.log(
    chalk.magenta("[AI-JUDGE][SIGNER]"),
    `vault=${vault} amount=${amount} score=${score} nonce=${nonce}`
  );

  const messageHash = buildMessageHash(
    borrower,
    vault,
    amount,
    BigInt(score),
    nonce
  );

  const wallet = getJudgeWallet();

  // wallet.signMessage(Uint8Array) → applies EIP-191 prefix internally
  const signature = await wallet.signMessage(ethers.getBytes(messageHash));
  const ethSignedHash = ethers.hashMessage(ethers.getBytes(messageHash));

  // Sanity-check: recover and verify before returning
  const recovered = ethers.recoverAddress(ethSignedHash, signature);
  if (recovered.toLowerCase() !== wallet.address.toLowerCase()) {
    throw new Error(
      `[AI-JUDGE][SIGNER] CRITICAL: Recovery mismatch! ` +
      `expected=${wallet.address} got=${recovered}`
    );
  }

  const now = Date.now();
  const approval: JudgeApproval = {
    borrower,
    vault,
    amount,
    score,
    nonce,
    signature,
    messageHash,
    ethSignedHash,
    approvedAt: Math.floor(now / 1_000),
    expiresAt: Math.floor((now + APPROVAL_WINDOW_MS) / 1_000),
  };

  console.log(
    chalk.green("[AI-JUDGE][SIGNER]"),
    `Signature issued ✓  expires at ${new Date(now + APPROVAL_WINDOW_MS).toISOString()}`
  );
  console.log(
    chalk.magenta("[AI-JUDGE][SIGNER]"),
    `sig[0..20]: ${signature.slice(0, 22)}...`
  );

  return approval;
}

/**
 * Verify a signature offline (used in tests and audit paths).
 */
export function verifySignature(
  borrower: string,
  vault: string,
  amount: bigint,
  score: number,
  nonce: bigint,
  signature: string
): { valid: boolean; recovered: string } {
  const messageHash = buildMessageHash(
    borrower,
    vault,
    amount,
    BigInt(score),
    nonce
  );
  const ethSignedHash = ethers.hashMessage(ethers.getBytes(messageHash));
  const recovered = ethers.recoverAddress(ethSignedHash, signature);
  const valid = recovered.toLowerCase() === getJudgeWallet().address.toLowerCase();
  return { valid, recovered };
}

