// Day 1, script 3: a deposit address for USDT on BSC, then wait for the confidential balance.
import { createIdempotencyKey } from "@near-intents-agent-api/sdk";
import { formatUnits, parseUnits } from "viem";
import { follow, liveAgent, need, saveState, sleep, step, StepFailed } from "./lib/d1.ts";

const SEND_USDT = "5";

await step("d1-03", "Deposit USDT from BSC into the confidential balance.", async ({ raw, note }) => {
  const { state, usdt, agentId, api } = liveAgent();
  if (state.deposit?.credited) throw new StepFailed("The day-1 deposit is already credited. Nothing was created.");
  const show = (atomic: string | bigint) => `${formatUnits(BigInt(atomic), usdt.decimals)} USDT`;
  const readBalance = async () => {
    const view = await api.getBalances(agentId); // the confidential balance
    return { view, entry: view.balances.find((balance) => balance.asset_id === usdt.asset_id) };
  };

  const before = await readBalance();
  raw("balances_before", before.view);

  // One key makes one address, so a re-run prints the same address.
  const idempotencyKey = state.deposit?.idempotencyKey ?? createIdempotencyKey();
  saveState({ deposit: { ...state.deposit, idempotencyKey } });
  const deposit = await api.deposit(agentId, { origin_asset: usdt.asset_id }, { idempotencyKey });
  raw("deposit", deposit);
  saveState({ deposit: { idempotencyKey, correlationId: deposit.correlation_id } });

  const { deposit_address: address, min_amount: min, expires_at: expires, memo } = deposit.details;
  need(address, "The API returned no deposit_address. Send nothing.");
  need(min, "The API returned no min_amount. Send nothing.");
  if (BigInt(min!) > parseUnits(SEND_USDT, usdt.decimals))
    throw new StepFailed(`The minimum deposit is ${show(min!)}, above the planned ${SEND_USDT} USDT. Send nothing.`);

  note(`Deposit address (BSC): \`${address}\`.`);
  note(`Minimum ${show(min!)}, expires ${expires}.${memo ? ` Memo: \`${memo}\`.` : ""}`);
  console.log(`\n>>> Send about ${SEND_USDT} USDT (BEP-20, on BSC) to ${address}${memo ? ` with memo ${memo}` : ""}`);
  console.log(">>> Stay under 10 USDT. Waiting up to 60 minutes; re-running resumes with the same address.\n");

  const status = await follow(api, deposit.correlation_id, 60 * 60_000);
  raw("status", status);
  if (status.status !== "SUCCESS") throw new StepFailed(`The deposit ended ${status.status}: ${status.failure_code ?? "no code"}`);

  const target = BigInt(before.entry?.balance_raw ?? "0");
  const deadline = Date.now() + 5 * 60_000;
  let after = await readBalance();
  while (BigInt(after.entry?.balance_raw ?? "0") <= target && Date.now() < deadline) {
    await sleep(5_000);
    after = await readBalance();
  }
  raw("balances_after", after.view);
  const held = BigInt(after.entry?.balance_raw ?? "0");
  // On a resumed run the credit can already be in the first read, so only an empty balance is a failure.
  if (held === 0n) throw new StepFailed("The deposit reads SUCCESS but the confidential balance shows no USDT.");

  saveState({ deposit: { idempotencyKey, correlationId: deposit.correlation_id, credited: true } });
  note(`Confidential balance: ${show(held)} (was ${show(target)} when this run started).`);
  if (status.type === "deposit") {
    for (const [name, hash] of Object.entries({ tx_hash: status.details.tx_hash, destination_tx_hash: status.details.destination_tx_hash }))
      if (hash) note(`${name}: ${hash.startsWith("0x") ? `[${hash}](https://bscscan.com/tx/${hash})` : `\`${hash}\``}.`);
  }
  note(`Deposit address on BscScan: https://bscscan.com/address/${address}#tokentxns`);
});
