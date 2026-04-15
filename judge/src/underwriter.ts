/**
 * Judge AI Underwriter
 *
 * Fetches borrower transaction history from X Layer RPC,
 * runs LLM-based risk analysis, and returns a scored decision.
 *
 * Decision matrix:
 *   - No history          → STARTER credit line (5 USDT, score = 50)
 *   - Score >= threshold  → APPROVE requested amount (or capped)
 *   - Score < threshold   → REJECT
 */

import { ethers } from "ethers";
import Anthropic from "@anthropic-ai/sdk";
import chalk from "chalk";
import type {
  BorrowerHistory,
  RiskAnalysisResult,
} from "./types.js";

// ─── Constants ────────────────────────────────────────────────────────────────

const X_LAYER_RPC = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech";
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

/** Minimum score to approve credit (configurable via env) */
const MIN_APPROVAL_SCORE = parseInt(process.env.MIN_APPROVAL_SCORE ?? "55", 10);

/** Starter credit line for unknown agents: 5 USDT (6 decimals) */
const STARTER_CREDIT_USDT = 5_000_000n;

/** Hard ceiling on any single approval: 1000 USDT */
const MAX_SINGLE_APPROVAL = 1_000_000_000n;

/** Maximum transactions to fetch for analysis */
const MAX_TX_FETCH = 20;

// ─── RPC provider ────────────────────────────────────────────────────────────

let _provider: ethers.JsonRpcProvider | null = null;

function getProvider(): ethers.JsonRpcProvider {
  if (!_provider) {
    _provider = new ethers.JsonRpcProvider(X_LAYER_RPC);
  }
  return _provider;
}

// ─── History fetching ─────────────────────────────────────────────────────────

/**
 * Fetch recent transaction history for a borrower from X Layer.
 * Uses eth_getTransactionCount + block scanning for simplicity.
 * In production, replace with Blockscout/OKLink API for richer data.
 */
export async function fetchBorrowerHistory(
  borrower: string
): Promise<BorrowerHistory> {
  console.log(
    chalk.blue("[AI-JUDGE][ON-CHAIN]"),
    `Fetching history for ${chalk.yellow(borrower)} from ${X_LAYER_RPC}`
  );

  const provider = getProvider();

  // Retry wrapper for RPC calls
  const txCount = await withRetry(
    () => provider.getTransactionCount(borrower),
    "getTransactionCount"
  );

  const balance = await withRetry(
    () => provider.getBalance(borrower),
    "getBalance"
  );

  console.log(
    chalk.blue("[AI-JUDGE][ON-CHAIN]"),
    `tx count=${txCount} balance=${ethers.formatEther(balance)} OKB`
  );

  const transactions: TransactionRecord[] = [];

  if (txCount > 0) {
    // Scan last N blocks to gather transactions
    // For X Layer mainnet, use Blockscout API in production
    const latestBlock = await withRetry(
      () => provider.getBlockNumber(),
      "getBlockNumber"
    );

    const scanDepth = Math.min(500, latestBlock);
    const fromBlock = latestBlock - scanDepth;

    console.log(
      chalk.blue("[AI-JUDGE][ON-CHAIN]"),
      `Scanning blocks ${fromBlock}–${latestBlock}`
    );

    for (
      let blockNum = latestBlock;
      blockNum >= fromBlock && transactions.length < MAX_TX_FETCH;
      blockNum--
    ) {
      const block = await withRetry(
        () => provider.getBlock(blockNum, true),
        `getBlock(${blockNum})`
      );
      if (!block || !block.transactions) continue;

      for (const txHash of block.transactions) {
        if (transactions.length >= MAX_TX_FETCH) break;

        const tx = await withRetry(
          () => provider.getTransaction(txHash as string),
          `getTx(${(txHash as string).slice(0, 10)})`
        );
        if (!tx) continue;

        if (
          tx.from.toLowerCase() !== borrower.toLowerCase() &&
          tx.to?.toLowerCase() !== borrower.toLowerCase()
        ) {
          continue;
        }

        const receipt = await withRetry(
          () => provider.getTransactionReceipt(tx.hash),
          "getReceipt"
        );

        transactions.push({
          hash: tx.hash,
          blockNumber: block.number,
          timestamp: block.timestamp,
          from: tx.from,
          to: tx.to ?? null,
          value: ethers.formatEther(tx.value),
          gasUsed: receipt?.gasUsed?.toString() ?? "0",
          status: receipt
            ? receipt.status === 1
              ? "success"
              : "failed"
            : "pending",
          methodId: tx.data.length >= 10 ? tx.data.slice(0, 10) : undefined,
        });
      }
    }
  }

  const failureRate =
    transactions.length > 0
      ? transactions.filter((t) => t.status === "failed").length /
        transactions.length
      : 0;

  const totalVolume = transactions
    .reduce((acc, t) => acc + parseFloat(t.value), 0)
    .toFixed(6);

  const history: BorrowerHistory = {
    address: borrower,
    transactionCount: txCount,
    transactions,
    firstSeenBlock:
      transactions.length > 0
        ? Math.min(...transactions.map((t) => t.blockNumber))
        : null,
    totalVolumeEth: totalVolume,
    failureRate,
    fetchedAt: Math.floor(Date.now() / 1_000),
  };

  console.log(
    chalk.blue("[AI-JUDGE][ON-CHAIN]"),
    `History fetched: ${transactions.length} txs, failureRate=${(failureRate * 100).toFixed(1)}%`
  );

  return history;
}

// ─── LLM Risk Analysis ────────────────────────────────────────────────────────

/**
 * Pass borrower history to Claude and receive a structured risk assessment.
 * Non-blocking: does not block the LLM thread on RPC waits.
 */
export async function analyzeRisk(
  history: BorrowerHistory,
  requestedAmount: bigint
): Promise<RiskAnalysisResult> {
  console.log(
    chalk.magenta("[AI-JUDGE]"),
    `Running LLM risk analysis for ${chalk.yellow(history.address)}`
  );

  // ── Shortcut: no history → starter credit ────────────────────────────────
  if (history.transactionCount === 0 || history.transactions.length === 0) {
    console.log(
      chalk.yellow("[AI-JUDGE]"),
      "No on-chain history detected → issuing Starter Credit Line (5 USDT)"
    );
    return {
      score: 50,
      confidence: "low",
      reasoning:
        "Agent has no on-chain history. Issuing minimum starter credit line " +
        "to allow bootstrapping. Requires repayment before limit increase.",
      flags: ["thin_history", "new_agent"],
      approvedAmount: STARTER_CREDIT_USDT,
      decision: "starter",
    };
  }

  if (!ANTHROPIC_API_KEY) {
    console.warn(
      chalk.yellow("[AI-JUDGE]"),
      "ANTHROPIC_API_KEY not set — using heuristic fallback"
    );
    return heuristicFallback(history, requestedAmount);
  }

  const client = new Anthropic({ apiKey: ANTHROPIC_API_KEY });

  const historyJson = JSON.stringify(
    {
      address: history.address,
      transactionCount: history.transactionCount,
      totalVolumeEth: history.totalVolumeEth,
      failureRate: history.failureRate,
      recentTransactions: history.transactions.slice(0, 10).map((t) => ({
        hash: t.hash.slice(0, 18) + "…",
        from: t.from,
        to: t.to,
        value: t.value,
        status: t.status,
        methodId: t.methodId,
      })),
    },
    null,
    2
  );

  const prompt = `You are an AI credit underwriter for an autonomous agent credit protocol on X Layer (EVM).

Analyze the following on-chain transaction history for an AI agent and return a JSON risk assessment.

BORROWER: ${history.address}
REQUESTED CREDIT AMOUNT: ${requestedAmount.toString()} (asset smallest units, e.g. USDT has 6 decimals)
TRANSACTION HISTORY:
${historyJson}

RISK CRITERIA:
- intent: Are transactions purposeful and consistent (DeFi, contract calls, payments)?
- reliability: Low failure rate (<10%) is positive. High failure rate (>30%) is negative.
- volume: Higher cumulative volume indicates an active, productive agent.
- consistency: Regular activity suggests stable operation.
- age: Older first-seen block indicates established history.

Return ONLY valid JSON in this exact schema (no markdown, no explanation):
{
  "score": <integer 0-100>,
  "confidence": "<low|medium|high>",
  "reasoning": "<1-3 sentence explanation>",
  "flags": ["<flag1>", "<flag2>"],
  "decision": "<approve|starter|reject>",
  "approvedAmount": <integer in asset smallest units>
}

Rules:
- score >= 70: decision = "approve", approvedAmount up to requested amount (max 1000000000)
- score 50-69: decision = "approve", approvedAmount = min(requested, 50000000) [50 USDT cap]
- score 40-49: decision = "starter", approvedAmount = 5000000 [5 USDT starter]
- score < 40 OR failureRate > 0.5: decision = "reject", approvedAmount = 0
- Never approve more than the requested amount
- Do not include markdown fences`;

  const response = await client.messages.create({
    model: "claude-sonnet-4-6",
    max_tokens: 512,
    messages: [{ role: "user", content: prompt }],
  });

  const rawText =
    response.content[0].type === "text" ? response.content[0].text : "";

  console.log(chalk.magenta("[AI-JUDGE]"), `LLM response: ${rawText.slice(0, 200)}`);

  let parsed: {
    score: number;
    confidence: "low" | "medium" | "high";
    reasoning: string;
    flags: string[];
    decision: "approve" | "starter" | "reject";
    approvedAmount: number;
  };

  try {
    parsed = JSON.parse(rawText.trim());
  } catch {
    console.warn(
      chalk.yellow("[AI-JUDGE]"),
      "LLM returned non-JSON response — using heuristic fallback"
    );
    return heuristicFallback(history, requestedAmount);
  }

  // Clamp approved amount using BigInt comparisons to avoid precision loss
  let approvedAmount = BigInt(Math.max(0, parsed.approvedAmount));
  if (approvedAmount > requestedAmount) approvedAmount = requestedAmount;
  if (approvedAmount > MAX_SINGLE_APPROVAL) approvedAmount = MAX_SINGLE_APPROVAL;
  const clampedAmount = approvedAmount;

  return {
    score: Math.max(0, Math.min(100, parsed.score)),
    confidence: parsed.confidence,
    reasoning: parsed.reasoning,
    flags: Array.isArray(parsed.flags) ? parsed.flags : [],
    approvedAmount: clampedAmount,
    decision: parsed.decision,
  };
}

// ─── Heuristic fallback ───────────────────────────────────────────────────────

function heuristicFallback(
  history: BorrowerHistory,
  requestedAmount: bigint
): RiskAnalysisResult {
  const { transactionCount, failureRate, totalVolumeEth } = history;
  const volume = parseFloat(totalVolumeEth);

  let score = 50;
  const flags: string[] = [];

  if (transactionCount > 100) score += 20;
  else if (transactionCount > 20) score += 10;
  else if (transactionCount < 5) { score -= 15; flags.push("thin_history"); }

  if (failureRate > 0.5) { score -= 40; flags.push("excessive_failure_rate"); }
  else if (failureRate > 0.3) { score -= 20; flags.push("high_failure_rate"); }
  else if (failureRate < 0.05) score += 15;

  if (volume > 10) score += 10;
  else if (volume < 0.01) { score -= 10; flags.push("low_volume"); }

  score = Math.max(0, Math.min(100, score));

  let decision: "approve" | "starter" | "reject";
  let approvedAmount: bigint;

  if (score >= MIN_APPROVAL_SCORE) {
    decision = "approve";
    approvedAmount =
      requestedAmount > MAX_SINGLE_APPROVAL
        ? MAX_SINGLE_APPROVAL
        : requestedAmount;
  } else if (score >= 40) {
    decision = "starter";
    approvedAmount = STARTER_CREDIT_USDT;
  } else {
    decision = "reject";
    approvedAmount = 0n;
  }

  return {
    score,
    confidence: "medium",
    reasoning: `Heuristic analysis: ${transactionCount} txs, ${(failureRate * 100).toFixed(1)}% failure, ${volume} OKB volume.`,
    flags,
    approvedAmount,
    decision,
  };
}

// ─── Retry helper ─────────────────────────────────────────────────────────────

async function withRetry<T>(
  fn: () => Promise<T>,
  label: string,
  maxRetries = 3,
  baseDelayMs = 500
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const delay = baseDelayMs * Math.pow(2, attempt);
      console.warn(
        chalk.yellow("[AI-JUDGE][ON-CHAIN]"),
        `${label} failed (attempt ${attempt + 1}/${maxRetries}), retry in ${delay}ms`
      );
      await sleep(delay);
    }
  }
  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
