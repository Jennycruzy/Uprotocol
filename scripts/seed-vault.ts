/**
 * Seed the vault with USDT liquidity via ERC4626 deposit.
 *
 * Run: npx tsx scripts/seed-vault.ts
 *
 * The depositor receives vault shares (ucvSHARE) in return.
 * Credit claims draw from this deposited liquidity.
 *
 * Requires: DEPLOYER_PRIVATE_KEY (or any funded wallet), VAULT_ADDRESS,
 *           ASSET_ADDRESS (USDT) in .env
 */

import { ethers } from "ethers";
import chalk from "chalk";
import dotenv from "dotenv";

dotenv.config();

const RPC_URL       = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech";
const VAULT_ADDRESS = process.env.VAULT_ADDRESS;
const ASSET_ADDRESS = process.env.ASSET_ADDRESS;
const DEPOSITOR_KEY = process.env.DEPLOYER_PRIVATE_KEY; // reuse deployer as initial depositor

if (!VAULT_ADDRESS || !ASSET_ADDRESS || !DEPOSITOR_KEY) {
  console.error(chalk.red(
    "[SEED] Missing env vars: VAULT_ADDRESS, ASSET_ADDRESS, DEPLOYER_PRIVATE_KEY"
  ));
  process.exit(1);
}

const VAULT_ABI = [
  "function deposit(uint256 assets, address receiver) returns (uint256 shares)",
  "function totalAssets() view returns (uint256)",
  "function asset() view returns (address)",
];

const ERC20_ABI = [
  "function balanceOf(address) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
];

async function main() {
  const network = ethers.Network.from(BigInt(process.env.CHAIN_ID ?? "196"));
  const provider = new ethers.JsonRpcProvider(RPC_URL, network, {
    staticNetwork: network,
    batchMaxCount: 1,
  });
  const depositor = new ethers.Wallet(DEPOSITOR_KEY!, provider);

  const vault = new ethers.Contract(VAULT_ADDRESS!, VAULT_ABI, depositor);
  const asset = new ethers.Contract(ASSET_ADDRESS!, ERC20_ABI, depositor);

  const symbol = await asset.symbol();
  const decimals = await asset.decimals();
  const balance = await asset.balanceOf(depositor.address);

  console.log(chalk.bold("\n═══════════════════════════════════════════════════════"));
  console.log(chalk.bold("  Vault Seeder — Universal Credit Protocol"));
  console.log(chalk.bold("═══════════════════════════════════════════════════════\n"));
  console.log(`  Depositor: ${depositor.address}`);
  console.log(`  Vault:     ${VAULT_ADDRESS}`);
  console.log(`  Asset:     ${symbol} (${ASSET_ADDRESS})`);
  console.log(`  Balance:   ${ethers.formatUnits(balance, decimals)} ${symbol}`);

  if (balance === 0n) {
    console.error(chalk.red("\n  Depositor has no USDT. Transfer USDT first.\n"));
    process.exit(1);
  }

  // Deposit the full balance (or cap at 5 USDT for testing)
  const maxDeposit = 2n * 10n ** BigInt(decimals); // 2 USDT
  const depositAmount = balance < maxDeposit ? balance : maxDeposit;

  console.log(`\n  Depositing: ${ethers.formatUnits(depositAmount, decimals)} ${symbol}`);

  // Approve vault to spend
  const currentAllowance = await asset.allowance(depositor.address, VAULT_ADDRESS);
  if (currentAllowance < depositAmount) {
    console.log(chalk.blue("  Approving vault..."));
    const approveTx = await asset.approve(VAULT_ADDRESS, depositAmount);
    await approveTx.wait(1, 60_000);
    console.log(chalk.green("  Approved"));
  }

  // Deposit via ERC4626
  console.log(chalk.blue("  Calling vault.deposit()..."));
  const tx = await vault.deposit(depositAmount, depositor.address);
  const receipt = await tx.wait(1, 60_000);
  console.log(chalk.green(`  Deposited in block ${receipt?.blockNumber}`));

  const totalAssets = await vault.totalAssets();
  console.log(`\n  Vault total assets: ${ethers.formatUnits(totalAssets, decimals)} ${symbol}`);
  console.log(chalk.green.bold("\n  Vault seeded. Agents can now claim credit.\n"));
}

main().catch((err) => {
  console.error(chalk.red("[SEED][ERROR]"), err);
  process.exit(1);
});
