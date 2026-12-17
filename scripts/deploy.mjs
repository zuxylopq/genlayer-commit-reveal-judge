// Deploy CommitRevealJudge to GenLayer Studionet and run a full demo
// dispute through every phase: create -> commit A -> commit B ->
// reveal A -> reveal B -> adjudicate -> read the verdict back.
//
// Demo setup: party A is the dedicated agent wallet (key read from
// ~/.genlayer-agent/key, never printed). Party B is a throwaway
// testnet account generated in memory for this demo only, funded with
// free test GEN via the studionet funding RPC; its key is never saved
// or printed. Salts are random per run and only become public inside
// the reveal transactions, exactly as the protocol intends.
//
// Studionet notes:
// - Transactions need explicit fees: estimate first, then pass
//   { distribution, feeValue } with the call.
// - Test GEN only, no real money anywhere.
import { createAccount, createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const rawKey = readFileSync(join(homedir(), ".genlayer-agent", "key"), "utf8").trim();
const accountA = createAccount(rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`);
const accountB = createAccount(); // ephemeral demo party, key stays in memory
const clientA = createClient({ chain: studionet, account: accountA });
const clientB = createClient({ chain: studionet, account: accountB });
console.log("party A (deployer):", accountA.address);
console.log("party B (ephemeral demo account):", accountB.address);

async function ensureFunded(client, address, label) {
  let balance = await client.getBalance({ address });
  console.log(label, "balance (wei):", balance.toString());
  if (balance < 10n ** 17n) {
    console.log(label, "topping up test GEN...");
    // genlayer-js fundAccount() refuses non-localnet chains; the
    // underlying studionet RPC works directly and is free.
    await client.request({
      method: "sim_fundAccount",
      params: [address, 1000000000000000000],
    });
    balance = await client.getBalance({ address });
    console.log(label, "balance after top-up (wei):", balance.toString());
  }
}
await ensureFunded(clientA, accountA.address, "A");
await ensureFunded(clientA, accountB.address, "B");

async function waitAccepted(client, hash, label) {
  const receipt = await client.waitForTransactionReceipt({
    hash,
    status: TransactionStatus.ACCEPTED,
    retries: 60,
    interval: 5000,
  });
  console.log(label, "status:", receipt?.statusName ?? receipt?.status);
  return receipt;
}

async function write(client, address, functionName, args, label) {
  const fees = await client.estimateTransactionFeesForWrite({
    address,
    functionName,
    args,
  });
  console.log(label, "feeValue (wei):", fees.feeValue.toString());
  const hash = await client.writeContract({
    address,
    functionName,
    args,
    value: 0n,
    fees: { distribution: fees.distribution, feeValue: fees.feeValue },
  });
  console.log(label, "tx:", hash);
  await waitAccepted(client, hash, label);
  return hash;
}

async function phase(address, caseId) {
  const value = await clientA.readContract({
    address,
    functionName: "get_phase",
    args: [caseId],
  });
  console.log("phase:", value);
  return value;
}

// --- deploy -------------------------------------------------------------
const code = readFileSync(join(root, "contracts", "commit_reveal_judge.py"), "utf8");
const deployFees = await clientA.estimateTransactionFees();
console.log("deploy feeValue (wei):", deployFees.feeValue.toString());
const deployHash = await clientA.deployContract({
  code,
  args: [],
  leaderOnly: false,
  fees: { distribution: deployFees.distribution, feeValue: deployFees.feeValue },
});
console.log("deploy tx:", deployHash);
const deployReceipt = await waitAccepted(clientA, deployHash, "deploy");
const contractAddress =
  deployReceipt?.data?.contract_address ??
  deployReceipt?.contractAddress ??
  deployReceipt?.to ??
  null;
console.log("contract address:", contractAddress);
if (!contractAddress) {
  console.log("receipt keys:", Object.keys(deployReceipt ?? {}));
  process.exit(1);
}

// --- demo dispute ---------------------------------------------------------
// Question: when was Python first released? A says 1991 and seals the
// Wikipedia article; B says 2000 and seals the official Python FAQ
// (whose own history section contradicts B). Neither URL is visible
// on-chain until both commitments are in.
const demo = {
  caseId: "demo-python-release-year",
  question: "In what year was the Python programming language first released?",
  positionA: "Python was first released in 1991.",
  positionB: "Python was first released in 2000.",
  evidenceA: "https://en.wikipedia.org/wiki/Python_(programming_language)",
  evidenceB: "https://docs.python.org/3/faq/general.html",
};
const saltA = randomBytes(16).toString("hex");
const saltB = randomBytes(16).toString("hex");
const commitment = (url, salt) =>
  createHash("sha256").update(`${url}|${salt}`).digest("hex");

const txs = {};
txs.create = await write(
  clientA,
  contractAddress,
  "create_case",
  [demo.caseId, demo.question, demo.positionA, demo.positionB, accountA.address, accountB.address],
  "create_case",
);
await phase(contractAddress, demo.caseId);
txs.commitA = await write(
  clientA, contractAddress, "commit",
  [demo.caseId, commitment(demo.evidenceA, saltA)], "commit A",
);
txs.commitB = await write(
  clientB, contractAddress, "commit",
  [demo.caseId, commitment(demo.evidenceB, saltB)], "commit B",
);
await phase(contractAddress, demo.caseId);
txs.revealA = await write(
  clientA, contractAddress, "reveal",
  [demo.caseId, demo.evidenceA, saltA], "reveal A",
);
txs.revealB = await write(
  clientB, contractAddress, "reveal",
  [demo.caseId, demo.evidenceB, saltB], "reveal B",
);
await phase(contractAddress, demo.caseId);
txs.adjudicate = await write(
  clientA, contractAddress, "adjudicate", [demo.caseId], "adjudicate",
);

// --- read back ------------------------------------------------------------
const caseRecord = await clientA.readContract({
  address: contractAddress, functionName: "get_case", args: [demo.caseId],
});
const verdict = await clientA.readContract({
  address: contractAddress, functionName: "get_verdict", args: [demo.caseId],
});
const finalPhase = await phase(contractAddress, demo.caseId);
const totalCases = await clientA.readContract({
  address: contractAddress, functionName: "get_total_cases", args: [],
});
console.log("demo case record:", caseRecord);
console.log("demo verdict:", verdict);
console.log("total cases:", totalCases.toString());

writeFileSync(
  join(root, "deployment.json"),
  JSON.stringify(
    {
      network: "studionet",
      chain_id: 61999,
      rpc: "https://studio.genlayer.com/api",
      contract_address: contractAddress,
      deploy_tx: deployHash,
      deployer: accountA.address,
      demo_case: {
        case_id: demo.caseId,
        question: demo.question,
        position_a: demo.positionA,
        position_b: demo.positionB,
        party_a: accountA.address,
        party_b: accountB.address,
        party_b_note:
          "throwaway testnet account generated in memory for the demo; key never saved",
        evidence_a: demo.evidenceA,
        evidence_b: demo.evidenceB,
        txs,
        record: JSON.parse(caseRecord),
        phase: finalPhase,
        verdict,
      },
      deployed_at: new Date().toISOString(),
    },
    null,
    2,
  ) + "\n",
);
console.log("wrote deployment.json");
