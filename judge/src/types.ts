/**
 * Shared TypeScript interfaces for the Judge AI Underwriter.
 */

// ─── On-chain data ────────────────────────────────────────────────────────────

export interface TransactionRecord {
  hash: string;
  blockNumber: number;
  timestamp: number;
  from: string;
  to: string | null;
  value: string;          // in ETH/OKB string representation
  gasUsed: string;
  status: "success" | "failed" | "pending";
  methodId?: string;      // first 4 bytes of input data
}

export interface BorrowerHistory {
  address: string;
  transactionCount: number;
  transactions: TransactionRecord[];
  firstSeenBlock: number | null;
  totalVolumeEth: string;
  failureRate: number;    // 0.0–1.0
  fetchedAt: number;      // unix timestamp
}

// ─── LLM risk analysis ────────────────────────────────────────────────────────

export interface RiskAnalysisResult {
  score: number;          // 0–100
  confidence: "low" | "medium" | "high";
  reasoning: string;
  flags: string[];        // e.g. ["high_failure_rate", "thin_history"]
  approvedAmount: bigint; // in asset's smallest unit
  decision: "approve" | "starter" | "reject";
}

// ─── Judge responses ──────────────────────────────────────────────────────────

export interface JudgeApproval {
  borrower: string;
  vault: string;
  amount: bigint;
  score: number;
  nonce: bigint;
  signature: string;      // 65-byte hex
  messageHash: string;    // pre-prefix hash
  ethSignedHash: string;  // post-prefix hash
  approvedAt: number;     // unix timestamp
  expiresAt: number;      // unix timestamp (approval window)
}

export interface JudgeRejection {
  borrower: string;
  vault: string;
  requestedAmount: bigint;
  reason: string;
  score: number;
  flags: string[];
}

export type JudgeResponse =
  | ({ status: "approved" } & JudgeApproval)
  | ({ status: "rejected" } & JudgeRejection);

// ─── Skill I/O ────────────────────────────────────────────────────────────────

export interface UnderwritingRequest {
  borrowerAddress: string;
  vaultAddress: string;
  requestedAmount: bigint;
}

export interface ClaimRequest {
  vaultAddress: string;
  amount: bigint;
  score: number;
  signature: string;
}

export interface X402InvoiceContext {
  url: string;
  amount: bigint;
  asset: string;
  vaultAddress: string;
  agentAddress: string;
  currentBalance: bigint;
}

// ─── Async polling ────────────────────────────────────────────────────────────

export interface TxPollOptions {
  maxWaitMs: number;      // default 60_000 (60s for X Layer)
  initialBackoffMs: number;
  maxBackoffMs: number;
  backoffMultiplier: number;
}

export interface TxReceipt {
  transactionHash: string;
  blockNumber: number;
  status: 0 | 1;
  gasUsed: bigint;
  confirmations: number;
}
