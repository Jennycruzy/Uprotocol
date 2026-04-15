/**
 * End-to-End Agent Test — proves the full credit cycle works on-chain.
 *
 * This script tests REAL on-chain interactions, not mocks.
 *
 * Prerequisites:
 *   - Contracts deployed (VAULT_ADDRESS + REVENUE_ROUTER_ADDRESS in .env)
 *   - Vault seeded with USDT liquidity (deposited via ERC4626 deposit)
 *   - JUDGE_PRIVATE_KEY and AGENT_PRIVATE_KEY in .env
 *   - Agent wallet has a small amount of OKB for gas
 *
 * Run: npx tsx scripts/test-agent.ts
 *
 * Test sequence:
 *   1. Verify contract state (vault liquidity, judge address match)
 *   2. Judge signs a credit approval for the agent
 *   3. Agent calls claimCredit() on-chain
 *   4. Verify debt increased, USDT received
 *   5. Agent repays the debt
 *   6. Verify debt cleared
 *   7. (Optional) Test RevenueRouter auto-repay path
 */

import { ethers } from "ethers";
import chalk from "chalk";
import dotenv from "dotenv";
import { signApproval, getJudgeAddress } from "../judge/src/signer.js";
import { fetchBorrowerHistory, analyzeRisk } from "../judge/src/underwriter.js";
import { validateAddress } from "../judge/src/validation.js";

dotenv.config();

// ─── Config ───────────────────────────────────────────────────────────────────

const RPC_URL       = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech";
const VAULT_ADDRESS = process.env.VAULT_ADDRESS;
const ROUTER_ADDRESS = process.env.REVENUE_ROUTER_ADDRESS;
const AGENT_KEY     = process.env.AGENT_PRIVATE_KEY;

if (!VAULT_ADDRESS || !AGENT_KEY) {
  console.error(chalk.red(
    "\n[TEST] Missing required env vars: VAULT_ADDRESS, AGENT_PRIVATE_KEY\n" +
    "Deploy first: npx tsx scripts/deploy.ts\n"
  ));
  process.exit(1);
}

// ─── ABIs ─────────────────────────────────────────────────────────────────────

const VAULT_ABI = [
  "function judge() view returns (address)",
  "function creditCeiling() view returns (uint256)",
  "function minScore() view returns (uint256)",
  "function feeBps() view returns (uint256)",
  "function revenueRouter() view returns (address)",
  "function debt(address) view returns (uint256)",
  "function nonces(address) view returns (uint256)",
  "function nextNonce(address) view returns (uint256)",
  "function availableCredit(address) view returns (uint256)",
  "function asset() view returns (address)",
  "function totalAssets() view returns (uint256)",
  "function claimCredit(uint256 amount, uint256 score, bytes signature) external",
  "function repay(uint256 amount) external",
  "function buildMessageHash(address borrower, uint256 amount, uint256 score, uint256 nonce) view returns (bytes32)",
];

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function approve(address spender, uint256 amount) returns (bool)",
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

const provider = new ethers.JsonRpcProvider(RPC_URL);
const agentWallet = new ethers.Wallet(AGENT_KEY, provider);
const agentAddress = agentWallet.address;
const vault = new ethers.Contract(VAULT_ADDRESS, VAULT_ABI, agentWallet);

function tag(label: string) {
  const colors: Record<string, typeof chalk.cyan> = {
    TEST: chalk.cyan,
    PASS: chalk.green,
    FAIL: chalk.red,
    INFO: chalk.yellow,
    CHAIN: chalk.blue,
  };
  return (colors[label] ?? chalk.white)(`[${label}]`);
}

let testsPassed = 0;
let testsFailed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    console.log(tag("PASS"), label);
    testsPassed++;
  } else {
    console.log(tag("FAIL"), label, detail ? chalk.red(`— ${detail}`) : "");
    testsFailed++;
  }
}

// ─── Test: Step 1 — Verify contract state ─────────────────────────────────────

async function step1_verifyState() {
  console.log(chalk.bold("\n─── Step 1: Verify Contract State ───"));

  const onChainJudge = await vault.judge();
  const expectedJudge = getJudgeAddress();
  assert(
    onChainJudge.toLowerCase() === expectedJudge.toLowerCase(),
    "Judge address matches .env key",
    `on-chain=${onChainJudge} expected=${expectedJudge}`
  );

  const ceiling = await vault.creditCeiling();
  assert(ceiling > 0n, `Credit ceiling = ${ceiling}`);

  const minScore = await vault.minScore();
  console.log(tag("INFO"), `Min score = ${minScore}`);

  const feeBps = await vault.feeBps();
  console.log(tag("INFO"), `Fee = ${feeBps} bps`);

  const assetAddr = await vault.asset();
  const asset = new ethers.Contract(assetAddr, ERC20_ABI, provider);
  const symbol = await asset.symbol();
  const decimals = await asset.decimals();
  console.log(tag("INFO"), `Asset = ${symbol} (${assetAddr}), decimals=${decimals}`);

  const totalAssets = await vault.totalAssets();
  assert(totalAssets > 0n, `Vault has liquidity: ${totalAssets} ${symbol}`, "Vault is empty — deposit USDT first");

  const agentOkb = await provider.getBalance(agentAddress);
  assert(agentOkb > 0n, `Agent has gas: ${ethers.formatEther(agentOkb)} OKB`, "Agent needs OKB for gas");

  if (ROUTER_ADDRESS) {
    const onChainRouter = await vault.revenueRouter();
    assert(
      onChainRouter.toLowerCase() === ROUTER_ADDRESS.toLowerCase(),
      "RevenueRouter wired to vault",
      `on-chain=${onChainRouter} expected=${ROUTER_ADDRESS}`
    );
  }

  return { assetAddr, symbol, decimals };
}

// ─── Test: Step 2 — Judge underwriting ────────────────────────────────────────

async function step2_judgeUnderwrite(decimals: bigint) {
  console.log(chalk.bold("\n─── Step 2: Judge AI Underwriting ───"));

  // Fetch history (will likely be thin for a test wallet)
  const history = await fetchBorrowerHistory(agentAddress);
  console.log(tag("INFO"), `Agent tx count: ${history.transactionCount}`);

  // Run risk analysis
  const requestedAmount = 5n * 10n ** decimals; // 5 USDT
  const analysis = await analyzeRisk(history, requestedAmount);
  console.log(tag("INFO"), `Risk score: ${analysis.score}, decision: ${analysis.decision}`);
  console.log(tag("INFO"), `Approved amount: ${analysis.approvedAmount}`);

  assert(
    analysis.decision !== "reject",
    `Agent not rejected (score=${analysis.score})`,
    `Rejected: ${analysis.reasoning}`
  );

  // Sign approval
  const nonce = await vault.nextNonce(agentAddress);
  console.log(tag("INFO"), `Current nonce: ${nonce}`);

  const approvedAmount = analysis.approvedAmount;
  const approval = await signApproval(
    agentAddress,
    VAULT_ADDRESS!,
    approvedAmount,
    analysis.score,
    nonce
  );

  assert(
    approval.signature.length === 132, // 0x + 130 hex chars
    `Signature generated (${approval.signature.slice(0, 22)}...)`,
  );

  // Verify the hash matches what the contract would compute
  const contractHash = await vault.buildMessageHash(
    agentAddress,
    approvedAmount,
    BigInt(analysis.score),
    nonce
  );
  assert(
    contractHash === approval.messageHash,
    "Hash matches on-chain buildMessageHash()",
    `contract=${contractHash} judge=${approval.messageHash}`
  );

  return { approval, approvedAmount, score: analysis.score };
}

// ─── Test: Step 3 — Claim credit on-chain ─────────────────────────────────────

async function step3_claimCredit(
  approvedAmount: bigint,
  score: number,
  signature: string,
  assetAddr: string
) {
  console.log(chalk.bold("\n─── Step 3: Claim Credit On-Chain ───"));

  const preDebt = await vault.debt(agentAddress);
  const asset = new ethers.Contract(assetAddr, ERC20_ABI, provider);
  const preBal = await asset.balanceOf(agentAddress);

  console.log(tag("CHAIN"), `Pre-claim: debt=${preDebt}, balance=${preBal}`);
  console.log(tag("CHAIN"), "Submitting claimCredit()...");

  let tx: ethers.TransactionResponse;
  try {
    const gasEstimate = await vault.claimCredit.estimateGas(approvedAmount, score, signature);
    tx = await vault.claimCredit(approvedAmount, score, signature, {
      gasLimit: (gasEstimate * 130n) / 100n, // 30% headroom
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    assert(false, "claimCredit() submitted", msg);
    return false;
  }

  console.log(tag("CHAIN"), `Tx submitted: ${tx.hash}`);
  console.log(tag("CHAIN"), "Waiting for confirmation (up to 60s)...");

  const receipt = await tx.wait(1, 60_000);
  assert(receipt !== null && receipt.status === 1, `Tx confirmed in block ${receipt?.blockNumber}`);

  const postDebt = await vault.debt(agentAddress);
  const postBal = await asset.balanceOf(agentAddress);
  const feeBps = await vault.feeBps();
  const expectedFee = (approvedAmount * feeBps) / 10_000n;
  const expectedDisbursed = approvedAmount - expectedFee;

  console.log(tag("CHAIN"), `Post-claim: debt=${postDebt}, balance=${postBal}`);

  assert(
    postDebt === preDebt + approvedAmount,
    `Debt increased by ${approvedAmount}`,
    `expected=${preDebt + approvedAmount} got=${postDebt}`
  );

  assert(
    postBal === preBal + expectedDisbursed,
    `Balance increased by ${expectedDisbursed} (after ${expectedFee} fee)`,
    `expected=${preBal + expectedDisbursed} got=${postBal}`
  );

  const newNonce = await vault.nextNonce(agentAddress);
  assert(newNonce > 0n, `Nonce incremented to ${newNonce}`);

  return true;
}

// ─── Test: Step 4 — Repay debt ────────────────────────────────────────────────

async function step4_repay(assetAddr: string) {
  console.log(chalk.bold("\n─── Step 4: Repay Debt ───"));

  const outstanding = await vault.debt(agentAddress);
  if (outstanding === 0n) {
    console.log(tag("INFO"), "No outstanding debt — skipping repay test");
    return;
  }

  console.log(tag("CHAIN"), `Outstanding debt: ${outstanding}`);

  // Agent must approve vault to pull repayment
  const asset = new ethers.Contract(assetAddr, ERC20_ABI, agentWallet);
  console.log(tag("CHAIN"), "Approving vault to pull repayment...");
  const approveTx = await asset.approve(VAULT_ADDRESS, outstanding);
  await approveTx.wait(1, 60_000);
  console.log(tag("CHAIN"), "Approval confirmed");

  // Repay
  console.log(tag("CHAIN"), `Calling repay(${outstanding})...`);
  const repayTx = await vault.repay(outstanding);
  const receipt = await repayTx.wait(1, 60_000);
  assert(receipt !== null && receipt.status === 1, `Repay tx confirmed in block ${receipt?.blockNumber}`);

  const postDebt = await vault.debt(agentAddress);
  assert(postDebt === 0n, `Debt cleared: ${postDebt}`, `expected=0 got=${postDebt}`);
}

// ─── Test: Step 5 — Replay protection ─────────────────────────────────────────

async function step5_replayProtection(
  approvedAmount: bigint,
  score: number,
  signature: string
) {
  console.log(chalk.bold("\n─── Step 5: Replay Protection ───"));
  console.log(tag("INFO"), "Attempting to reuse same signature (should revert)...");

  try {
    const gasEstimate = await vault.claimCredit.estimateGas(approvedAmount, score, signature);
    // If estimateGas succeeds, that's already wrong — but let's try the tx
    const tx = await vault.claimCredit(approvedAmount, score, signature, {
      gasLimit: gasEstimate,
    });
    const receipt = await tx.wait();
    // If we get here, the replay wasn't blocked
    assert(false, "Replay attack blocked", "Transaction succeeded — CRITICAL: replay protection broken");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isExpectedRevert =
      msg.includes("InvalidSignature") ||
      msg.includes("revert") ||
      msg.includes("execution reverted");
    assert(isExpectedRevert, "Replay attack blocked (tx reverted as expected)");
  }
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log(chalk.bold("\n═══════════════════════════════════════════════════════════"));
  console.log(chalk.bold("  UNIVERSAL CREDIT PROTOCOL — End-to-End Agent Test"));
  console.log(chalk.bold("═══════════════════════════════════════════════════════════\n"));

  console.log(tag("INFO"), `RPC:   ${RPC_URL}`);
  console.log(tag("INFO"), `Vault: ${VAULT_ADDRESS}`);
  console.log(tag("INFO"), `Agent: ${agentAddress}`);
  console.log(tag("INFO"), `Judge: ${getJudgeAddress()}`);

  // Step 1: verify contract state
  const { assetAddr, decimals } = await step1_verifyState();

  // Step 2: judge underwriting
  const { approval, approvedAmount, score } = await step2_judgeUnderwrite(BigInt(decimals));

  // Step 3: claim credit on-chain
  const claimed = await step3_claimCredit(approvedAmount, score, approval.signature, assetAddr);

  if (claimed) {
    // Step 4: repay
    await step4_repay(assetAddr);

    // Step 5: replay protection (reuse the old signature — nonce already incremented)
    await step5_replayProtection(approvedAmount, score, approval.signature);
  }

  // ── Summary ─────────────────────────────────────────────────────────────────
  console.log(chalk.bold("\n═══════════════════════════════════════════════════════════"));
  if (testsFailed === 0) {
    console.log(chalk.green.bold(`  ALL ${testsPassed} TESTS PASSED`));
    console.log(chalk.green("  Your agent credit protocol is fully operational."));
  } else {
    console.log(chalk.red.bold(`  ${testsFailed} FAILED / ${testsPassed + testsFailed} total`));
    console.log(chalk.red("  Fix failures before going to production."));
  }
  console.log(chalk.bold("═══════════════════════════════════════════════════════════\n"));

  process.exit(testsFailed > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(chalk.red.bold("\n[TEST][FATAL]"), err);
  process.exit(1);
});
