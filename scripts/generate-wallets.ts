/**
 * Generate fresh wallets for Judge, Agent, and Deployer roles.
 *
 * Run: npx tsx scripts/generate-wallets.ts
 *
 * Prints private keys + addresses — copy them into your .env file.
 * NEVER share or commit private keys.
 */

import { ethers } from "ethers";
import chalk from "chalk";

console.log(chalk.bold("\n═══════════════════════════════════════════════════════════"));
console.log(chalk.bold("  Universal Credit Protocol — Wallet Generator"));
console.log(chalk.bold("═══════════════════════════════════════════════════════════\n"));

const roles = ["DEPLOYER", "JUDGE", "AGENT"] as const;

for (const role of roles) {
  const wallet = ethers.Wallet.createRandom();
  console.log(chalk.cyan(`[${role}]`));
  console.log(`  Address:     ${chalk.yellow(wallet.address)}`);
  console.log(`  Private Key: ${wallet.privateKey}`);
  console.log();
}

console.log(chalk.bold("─────────────────────────────────────────────────────────"));
console.log(chalk.yellow("  Copy these into your .env file:"));
console.log();
console.log("  DEPLOYER_PRIVATE_KEY=0x...");
console.log("  JUDGE_PRIVATE_KEY=0x...");
console.log("  JUDGE_ADDRESS=0x...          (the Judge ADDRESS, not key)");
console.log("  AGENT_PRIVATE_KEY=0x...");
console.log();
console.log(chalk.red.bold("  NEVER commit .env or share private keys."));
console.log(chalk.bold("═══════════════════════════════════════════════════════════\n"));

console.log(chalk.bold("Next steps:"));
console.log("  1. Fund DEPLOYER with ~0.02 OKB for gas (X Layer faucet or transfer)");
console.log("  2. Fund AGENT with ~0.01 OKB for gas");
console.log("  3. Deploy contracts:  npx tsx scripts/deploy.ts");
console.log("  4. Deposit USDT into the vault (ERC4626 deposit)");
console.log("  5. Test the agent:   npx tsx scripts/test-agent.ts");
