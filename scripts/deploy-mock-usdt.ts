/**
 * Deploy MockUSDT on testnet and mint initial supply to deployer.
 *
 * Run: npx tsx scripts/deploy-mock-usdt.ts
 *
 * After running, copy the printed MOCK_USDT_ADDRESS into .env as ASSET_ADDRESS.
 * When moving to mainnet, revert ASSET_ADDRESS to the real USDT address:
 *   0x1E4a5963aBFD975d8c9021ce480b42188849D41d
 *
 * Requires: DEPLOYER_PRIVATE_KEY, X_LAYER_RPC in .env
 */

import { ethers } from "ethers";
import chalk from "chalk";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";

dotenv.config();

const MINT_AMOUNT = 10_000n * 1_000_000n; // 10,000 USDT (6 decimals)

async function main() {
  const rpcUrl     = process.env.X_LAYER_RPC ?? "https://testrpc.xlayer.tech";
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;

  if (!deployerKey) throw new Error("Missing DEPLOYER_PRIVATE_KEY in .env");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const deployer = new ethers.Wallet(deployerKey, provider);
  const { chainId } = await provider.getNetwork();

  console.log(chalk.bold("\n═══════════════════════════════════════════════════════"));
  console.log(chalk.bold("  MockUSDT Deployer — Universal Credit Protocol"));
  console.log(chalk.bold("═══════════════════════════════════════════════════════\n"));
  console.log(`  Deployer : ${deployer.address}`);
  console.log(`  Network  : ${rpcUrl}`);
  console.log(`  Chain ID : ${chainId}`);

  if (chainId === 196n) {
    throw new Error("Chain ID 196 is X Layer MAINNET. Use testnet (195) for MockUSDT.");
  }

  // ── Load artifact ─────────────────────────────────────────────────────────
  const artifactPath = path.join(
    process.cwd(),
    "contracts/out/MockUSDT.sol/MockUSDT.json"
  );
  if (!fs.existsSync(artifactPath)) {
    throw new Error(`Artifact not found: ${artifactPath}\nRun: npm run compile`);
  }
  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));

  // ── Deploy ────────────────────────────────────────────────────────────────
  console.log(chalk.blue("\n  Deploying MockUSDT..."));
  const Factory  = new ethers.ContractFactory(artifact.abi, artifact.bytecode.object, deployer);
  const contract = await Factory.deploy();
  await contract.waitForDeployment();
  const address  = await contract.getAddress();
  console.log(chalk.green(`  Deployed: ${chalk.yellow(address)}`));

  // ── Mint to deployer ──────────────────────────────────────────────────────
  console.log(chalk.blue(`  Minting ${Number(MINT_AMOUNT) / 1e6} USDT to ${deployer.address}...`));
  const tx = await (contract as any).mint(deployer.address, MINT_AMOUNT);
  await tx.wait();
  console.log(chalk.green("  Minted"));

  // ── Update .env ───────────────────────────────────────────────────────────
  const envPath   = path.join(process.cwd(), ".env");
  let   envText   = fs.readFileSync(envPath, "utf8");

  // Replace existing ASSET_ADDRESS line or append
  if (/^ASSET_ADDRESS=/m.test(envText)) {
    envText = envText.replace(/^ASSET_ADDRESS=.*/m, `ASSET_ADDRESS=${address}`);
  } else {
    envText += `\nASSET_ADDRESS=${address}`;
  }
  fs.writeFileSync(envPath, envText);

  console.log(chalk.bold("\n═══════════════════════════════════════════════════════"));
  console.log(chalk.green.bold("  MockUSDT ready"));
  console.log(chalk.bold("═══════════════════════════════════════════════════════"));
  console.log(`  Contract  : ${address}`);
  console.log(`  Minted    : ${Number(MINT_AMOUNT) / 1e6} USDT → ${deployer.address}`);
  console.log(chalk.yellow(`  .env updated: ASSET_ADDRESS=${address}`));
  console.log(chalk.dim("\n  When moving to mainnet, set:"));
  console.log(chalk.dim("  ASSET_ADDRESS=0x1E4a5963aBFD975d8c9021ce480b42188849D41d\n"));
}

main().catch((err) => {
  console.error(chalk.red("[MOCK-USDT][ERROR]"), err);
  process.exit(1);
});
