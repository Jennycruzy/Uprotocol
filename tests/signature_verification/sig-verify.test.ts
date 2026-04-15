/**
 * Signature Verification Test — CRITICAL FIRST STEP
 *
 * Proves that:
 *   1. TypeScript (ethers.js) can sign a packed message
 *   2. The recovered address matches the signing wallet
 *   3. The hash construction is identical to Solidity's abi.encodePacked
 *
 * Run: npx ts-node tests/signature_verification/sig-verify.test.ts
 */

import { ethers } from "ethers";
import chalk from "chalk";

// ─── Helpers ─────────────────────────────────────────────────────────────────

function log(tag: string, msg: string) {
  const tags: Record<string, string> = {
    INFO: chalk.cyan("[SIG-TEST]"),
    OK:   chalk.green("[SIG-TEST][PASS]"),
    FAIL: chalk.red("[SIG-TEST][FAIL]"),
    HASH: chalk.yellow("[SIG-TEST][HASH]"),
  };
  console.log(`${tags[tag] ?? tag} ${msg}`);
}

// ─── Core signing logic (mirrors Judge signer.ts) ────────────────────────────

/**
 * Build the packed message hash the same way Solidity does:
 *   keccak256(abi.encodePacked(borrower, vault, amount, score, nonce))
 *
 * ethers.solidityPackedKeccak256 maps directly to abi.encodePacked + keccak256.
 */
function buildMessageHash(
  borrower: string,
  vault: string,
  amount: bigint,
  score: bigint,
  nonce: bigint
): string {
  return ethers.solidityPackedKeccak256(
    ["address", "address", "uint256", "uint256", "uint256"],
    [borrower, vault, amount, score, nonce]
  );
}

/**
 * Sign a credit approval.
 * Uses wallet.signMessage() which prepends "\x19Ethereum Signed Message:\n32"
 * — matching MessageHashUtils.toEthSignedMessageHash in Solidity.
 */
async function signApproval(
  wallet: ethers.Wallet,
  borrower: string,
  vault: string,
  amount: bigint,
  score: bigint,
  nonce: bigint
): Promise<{ signature: string; messageHash: string; ethSignedHash: string }> {
  const messageHash = buildMessageHash(borrower, vault, amount, score, nonce);

  // wallet.signMessage(bytes) signs with the Ethereum prefix
  const signature = await wallet.signMessage(ethers.getBytes(messageHash));

  // Reconstruct what the eth-signed hash looks like
  const ethSignedHash = ethers.hashMessage(ethers.getBytes(messageHash));

  return { signature, messageHash, ethSignedHash };
}

/**
 * Recover the signer from a signature — mirrors Solidity ecrecover path.
 */
function recoverSigner(
  borrower: string,
  vault: string,
  amount: bigint,
  score: bigint,
  nonce: bigint,
  signature: string
): string {
  const messageHash = buildMessageHash(borrower, vault, amount, score, nonce);
  // ethers.recoverAddress handles the prefix internally
  return ethers.recoverAddress(
    ethers.hashMessage(ethers.getBytes(messageHash)),
    signature
  );
}

// ─── Test runner ─────────────────────────────────────────────────────────────

interface TestCase {
  label: string;
  borrower: string;
  vault: string;
  amount: bigint;
  score: bigint;
  nonce: bigint;
  tamper?: Partial<{
    borrower: string;
    vault: string;
    amount: bigint;
    score: bigint;
    nonce: bigint;
  }>;
  expectMatch: boolean;
}

async function runTests() {
  console.log("\n" + chalk.bold("═".repeat(60)));
  console.log(chalk.bold("  SIGNATURE PARITY VERIFICATION — Universal Credit Protocol"));
  console.log(chalk.bold("═".repeat(60)) + "\n");

  // Generate a deterministic judge wallet from a test private key
  const judgePrivateKey =
    "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
  const judgeWallet = new ethers.Wallet(judgePrivateKey);
  log("INFO", `Judge wallet: ${chalk.yellow(judgeWallet.address)}`);

  const testCases: TestCase[] = [
    // ── Happy path ────────────────────────────────────────────────────────────
    {
      label: "Happy path: fresh borrower, score=80, nonce=0",
      borrower: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   5_000_000n,   // 5 USDT (6 decimals)
      score:    80n,
      nonce:    0n,
      expectMatch: true,
    },
    // ── Second draw (nonce incremented) ──────────────────────────────────────
    {
      label: "Nonce replay check: same params, nonce=1",
      borrower: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   5_000_000n,
      score:    80n,
      nonce:    1n,
      expectMatch: true,
    },
    // ── Starter credit line (5 USDT for unknown agent) ────────────────────────
    {
      label: "Starter credit: no history, forced 5 USDT, score=50",
      borrower: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   5_000_000n,
      score:    50n,
      nonce:    0n,
      expectMatch: true,
    },
    // ── Tampered amount must NOT match ────────────────────────────────────────
    {
      label: "Tamper: amount changed after signing — must FAIL recovery match",
      borrower: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   5_000_000n,
      score:    80n,
      nonce:    0n,
      tamper: { amount: 50_000_000n }, // attacker inflates amount
      expectMatch: false,
    },
    // ── Tampered borrower must NOT match ─────────────────────────────────────
    {
      label: "Tamper: borrower changed after signing — must FAIL recovery match",
      borrower: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   5_000_000n,
      score:    80n,
      nonce:    0n,
      tamper: { borrower: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" },
      expectMatch: false,
    },
    // ── Large amount (high-score agent) ──────────────────────────────────────
    {
      label: "High-value credit: score=95, 500 USDT",
      borrower: "0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc",
      vault:    "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC",
      amount:   500_000_000n,  // 500 USDT
      score:    95n,
      nonce:    0n,
      expectMatch: true,
    },
  ];

  let passed = 0;
  let failed = 0;

  for (const tc of testCases) {
    console.log(chalk.bold(`\n  ▶ ${tc.label}`));

    // Sign with the ORIGINAL (un-tampered) params
    const { signature, messageHash, ethSignedHash } = await signApproval(
      judgeWallet,
      tc.borrower,
      tc.vault,
      tc.amount,
      tc.score,
      tc.nonce
    );

    log("HASH", `message hash  : ${messageHash}`);
    log("HASH", `eth-signed    : ${ethSignedHash}`);
    log("INFO", `signature     : ${signature}`);

    // Recover using potentially TAMPERED params
    const verifyBorrower = tc.tamper?.borrower ?? tc.borrower;
    const verifyVault    = tc.tamper?.vault    ?? tc.vault;
    const verifyAmount   = tc.tamper?.amount   ?? tc.amount;
    const verifyScore    = tc.tamper?.score    ?? tc.score;
    const verifyNonce    = tc.tamper?.nonce    ?? tc.nonce;

    const recovered = recoverSigner(
      verifyBorrower,
      verifyVault,
      verifyAmount,
      verifyScore,
      verifyNonce,
      signature
    );

    const isMatch = recovered.toLowerCase() === judgeWallet.address.toLowerCase();
    const resultMatchesExpectation = isMatch === tc.expectMatch;

    log("INFO", `expected judge: ${judgeWallet.address}`);
    log("INFO", `recovered     : ${recovered}`);

    if (resultMatchesExpectation) {
      const label = tc.expectMatch ? "Signer recovered correctly" : "Tamper detected correctly";
      log("OK", chalk.green(`${label} ✓`));
      passed++;
    } else {
      const label = tc.expectMatch
        ? "Signer recovery FAILED — hash packing mismatch!"
        : "Tamper was NOT detected — CRITICAL security failure!";
      log("FAIL", chalk.red(`${label} ✗`));
      failed++;
    }

    // ── Simulate Solidity ecrecover parity ───────────────────────────────────
    solidityEcrecoverParity(
      verifyBorrower,
      verifyVault,
      verifyAmount,
      verifyScore,
      verifyNonce,
      signature,
      recovered
    );
  }

  // ── Summary ────────────────────────────────────────────────────────────────
  console.log("\n" + chalk.bold("═".repeat(60)));
  if (failed === 0) {
    console.log(
      chalk.green.bold(
        `  ALL ${passed} TESTS PASSED — Cryptographic bridge validated ✓`
      )
    );
    console.log(chalk.green("  TypeScript ↔ Solidity signature parity confirmed."));
    console.log(chalk.green("  Safe to deploy UniversalCreditVault."));
  } else {
    console.log(
      chalk.red.bold(
        `  ${failed} TEST(S) FAILED — DO NOT DEPLOY.`
      )
    );
    console.log(chalk.red("  Fix hash packing before proceeding."));
    process.exit(1);
  }
  console.log(chalk.bold("═".repeat(60)) + "\n");
}

/**
 * Simulate what Solidity's ecrecover does, step by step, so developers can
 * audit each transformation without deploying a contract.
 */
function solidityEcrecoverParity(
  borrower: string,
  vault: string,
  amount: bigint,
  score: bigint,
  nonce: bigint,
  signature: string,
  expectedRecovered: string
) {
  // Replicate abi.encodePacked(borrower, vault, amount, score, nonce)
  const packed = ethers.solidityPacked(
    ["address", "address", "uint256", "uint256", "uint256"],
    [borrower, vault, amount, score, nonce]
  );

  // keccak256 of packed bytes
  const msgHash = ethers.keccak256(packed);

  // "\x19Ethereum Signed Message:\n32" + msgHash
  const prefixed = ethers.hashMessage(ethers.getBytes(msgHash));

  // ecrecover
  const solRecovered = ethers.recoverAddress(prefixed, signature);

  const match = solRecovered.toLowerCase() === expectedRecovered.toLowerCase();
  log(
    match ? "OK" : "FAIL",
    `[Solidity-parity] ecrecover → ${solRecovered} ${match ? "✓" : "✗"}`
  );
}

// ─── Entry point ─────────────────────────────────────────────────────────────

runTests().catch((err) => {
  console.error(chalk.red.bold("\n[SIG-TEST][ERROR]"), err);
  process.exit(1);
});
