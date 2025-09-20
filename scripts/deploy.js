const hre = require("hardhat");

async function main() {
  const HealthWallet = await hre.ethers.getContractFactory("HealthWallet");
  const hw = await HealthWallet.deploy();
  await hw.waitForDeployment();
  const addr = await hw.getAddress();
  console.log(`HealthWallet deployed to: ${addr}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
