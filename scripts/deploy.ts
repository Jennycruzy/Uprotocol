/**
 * Deployment script — UniversalCreditVault + RevenueRouter
 *
 * Run: npx ts-node --esm scripts/deploy.ts
 *
 * Requires: DEPLOYER_PRIVATE_KEY, JUDGE_PRIVATE_KEY, X_LAYER_RPC, ASSET_ADDRESS
 */

import { ethers } from "ethers";
import chalk from "chalk";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";

dotenv.config();

const LOG = (tag: string, msg: string) =>
  console.log(chalk.cyan(`[DEPLOY][${tag}]`), msg);

async function main() {
  const rpcUrl = process.env.X_LAYER_RPC ?? "https://rpc.xlayer.tech";
  const deployerKey = process.env.DEPLOYER_PRIVATE_KEY;
  const judgeAddress = process.env.JUDGE_ADDRESS; // public address of Judge wallet
  const assetAddress = process.env.ASSET_ADDRESS; // USDT on X Layer

  if (!deployerKey || !judgeAddress || !assetAddress) {
    throw new Error(
      "Required env vars: DEPLOYER_PRIVATE_KEY, JUDGE_ADDRESS, ASSET_ADDRESS"
    );
  }

  // Use staticNetwork to avoid batch-heavy network detection on rate-limited RPCs
  const chainId = BigInt(process.env.CHAIN_ID ?? "196");
  const network = ethers.Network.from(chainId);
  const provider = new ethers.JsonRpcProvider(rpcUrl, network, {
    staticNetwork: network,
    batchMaxCount: 1,
  });
  const deployer = new ethers.Wallet(deployerKey, provider);

  LOG("INFO", `Deployer:     ${deployer.address}`);
  LOG("INFO", `Judge:        ${judgeAddress}`);
  LOG("INFO", `Asset (USDT): ${assetAddress}`);
  LOG("INFO", `Network:      ${rpcUrl}`);
  LOG("INFO", `Chain ID:     ${chainId}`);

  // X Layer gas is cheap — hardcode 0.1 gwei to avoid slow getFeeData() calls
  const gasPrice = ethers.parseUnits("0.1", "gwei");
  LOG("INFO", `Gas price:    ${ethers.formatUnits(gasPrice, "gwei")} gwei`);

  // ── Load compiled artifacts ───────────────────────────────────────────────
  const artifactPath = path.join(
    process.cwd(),
    "contracts/out/UniversalCreditVault.sol/UniversalCreditVault.json"
  );
  const routerArtifactPath = path.join(
    process.cwd(),
    "contracts/out/RevenueRouter.sol/RevenueRouter.json"
  );

  if (!fs.existsSync(artifactPath)) {
    throw new Error(`Artifact not found: ${artifactPath}\nRun: forge build`);
  }

  const vaultArtifact  = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const routerArtifact = JSON.parse(fs.readFileSync(routerArtifactPath, "utf8"));

  // ── Deploy UniversalCreditVault (skip if VAULT_ADDRESS already set) ──────────
  const creditCeiling = BigInt(process.env.CREDIT_CEILING ?? "5000000"); // 5 USDT
  const minScore      = BigInt(process.env.ON_CHAIN_MIN_SCORE ?? "55");
  const feeBps        = BigInt(process.env.FEE_BPS ?? "50");

  let vaultAddress = process.env.VAULT_ADDRESS ?? "";
  if (vaultAddress) {
    LOG("OK", `Resuming — UniversalCreditVault already at: ${chalk.yellow(vaultAddress)}`);
  } else {
    LOG("INFO", "Deploying UniversalCreditVault...");

    const VaultFactory = new ethers.ContractFactory(
      vaultArtifact.abi,
      vaultArtifact.bytecode.object,
      deployer
    );

    const vault = await VaultFactory.deploy(
      assetAddress,
      judgeAddress,
      creditCeiling,
      minScore,
      feeBps,
      { gasPrice }
    );
    await vault.waitForDeployment();
    vaultAddress = await vault.getAddress();
    LOG("OK", `UniversalCreditVault deployed: ${chalk.yellow(vaultAddress)}`);
  }

  // ── Deploy RevenueRouter ──────────────────────────────────────────────────
  LOG("INFO", "Deploying RevenueRouter...");

  const RouterFactory = new ethers.ContractFactory(
    routerArtifact.abi,
    routerArtifact.bytecode.object,
    deployer
  );

  const router = await RouterFactory.deploy({ gasPrice });
  await router.waitForDeployment();
  const routerAddress = await router.getAddress();
  LOG("OK", `RevenueRouter deployed: ${chalk.yellow(routerAddress)}`);

  // ── Wire vault ↔ router ────────────────────────────────────────────────────
  LOG("INFO", "Setting RevenueRouter on vault...");
  const vaultContract = new ethers.Contract(
    vaultAddress,
    vaultArtifact.abi,
    deployer
  );
  const setRouterTx = await vaultContract.setRevenueRouter(routerAddress, { gasPrice });
  await setRouterTx.wait();
  LOG("OK", "RevenueRouter set on vault");

  LOG("INFO", "Approving vault in RevenueRouter...");
  const routerContract = new ethers.Contract(
    routerAddress,
    routerArtifact.abi,
    deployer
  );
  const approveTx = await routerContract.setVaultApproval(vaultAddress, true, { gasPrice });
  await approveTx.wait();
  LOG("OK", "Vault approved in RevenueRouter");

  // ── Print deployment summary ──────────────────────────────────────────────
  console.log("\n" + chalk.bold("═".repeat(60)));
  console.log(chalk.green.bold("  DEPLOYMENT COMPLETE"));
  console.log(chalk.bold("═".repeat(60)));
  console.log(`  UniversalCreditVault : ${vaultAddress}`);
  console.log(`  RevenueRouter        : ${routerAddress}`);
  console.log(`  Judge address        : ${judgeAddress}`);
  console.log(`  Asset (USDT)         : ${assetAddress}`);
  console.log(`  Credit ceiling       : ${creditCeiling} (${(Number(creditCeiling) / 1e6).toFixed(2)} USDT)`);
  console.log(`  Min score            : ${minScore}`);
  console.log(`  Protocol fee         : ${feeBps} bps`);
  console.log(chalk.bold("═".repeat(60)));

  // ── Write .env update ─────────────────────────────────────────────────────
  const envUpdate = `\n# Deployment ${new Date().toISOString()}\nVAULT_ADDRESS=${vaultAddress}\nREVENUE_ROUTER_ADDRESS=${routerAddress}\n`;
  fs.appendFileSync(".env", envUpdate);
  LOG("OK", "Addresses appended to .env");
}

main().catch((err) => {
  console.error(chalk.red("[DEPLOY][ERROR]"), err);
  process.exit(1);
});
