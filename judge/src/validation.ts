/**
 * Input validation helpers.
 *
 * Separated from signer.ts so that modules which only need validation
 * (e.g. agent-side skills) can import without requiring JUDGE_PRIVATE_KEY
 * in the environment.
 */

import { ethers } from "ethers";

export function validateAddress(addr: string, label: string): void {
  if (!ethers.isAddress(addr)) {
    throw new Error(`Invalid ${label} address: ${addr}`);
  }
  if (addr === ethers.ZeroAddress) {
    throw new Error(`${label} must not be zero address`);
  }
}

export function validateAmount(amount: bigint): void {
  if (amount <= 0n) {
    throw new Error(`Amount must be > 0, got ${amount}`);
  }
}

export function validateScore(score: number): void {
  if (score < 0 || score > 100) {
    throw new Error(`Score must be 0–100, got ${score}`);
  }
}
