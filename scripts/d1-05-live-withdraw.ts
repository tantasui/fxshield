// Day 1, script 5: pay one invoice for real, then verify its receipt the way a supplier would.
import { createInterface } from "node:readline/promises";
import { fetchWitnessCheckpoint, DEFAULT_BASE_URL, logTileReader, ReceiptNotCoveredError, verifyPaymentReceipt } from "@near-intents-agent-api/sdk";
import { formatUnits } from "viem";
import { follow, liveAgent, liveAmount, need, sleep, step, StepFailed, supplierAddress } from "./lib/d1.ts";

const INVOICE_ID = "INV-2027-0001";

// Pinned from https://docs.near-intents.org/integration/agent-api/receipts.md, never from the API itself.
const ORIGIN = "api.agentsonintents.com/log";
const WITNESS_PUBLIC_KEY = "598165a18b588f504e159c0e2573d73983ae22bf15cf80d36902276d63a11101";
const LOG_URL = "https://log.agentsonintents.com/";

await step("d1-05", "Pay one invoice live and verify its receipt.", async ({ raw, note }) => {
  const { state, usdt, agentId, api, assistant } = liveAgent();
  if (!state.dryRunsPassed) throw new StepFailed("The dry runs have not passed. Run d1:04 first.");
  const recipient = supplierAddress();
  const amount = liveAmount("1", usdt.decimals);

  // The key comes from the invoice id, so paying the same invoice again returns the first payment.
  const idempotencyKey = `invoice-${INVOICE_ID}`;

  // Real money: a person types "yes" first. Pass --yes to skip. With no terminal, the answer is empty and nothing is sent.
  if (!process.argv.includes("--yes")) {
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const question =
      `\nLIVE on mainnet: pay invoice ${INVOICE_ID}, ${formatUnits(BigInt(amount), usdt.decimals)} USDT to ${recipient} on BSC.\n` +
      `Idempotency-Key ${idempotencyKey}: if this invoice was already sent, the API returns that payment instead of paying again.\n` +
      `Type "yes" to send: `;
    // Closed input never answers question(), so a close counts as an empty answer.
    const answer = await new Promise<string>((resolve) => {
      prompt.once("close", () => resolve(""));
      prompt.question(question).then(resolve, () => resolve(""));
    });
    prompt.close();
    if (answer.trim() !== "yes") throw new StepFailed("Not confirmed. Nothing was sent.");
  }

  const payment = await assistant.withdraw(
    agentId,
    { asset: usdt.asset_id, amount, chain: "bsc", recipient, reference: INVOICE_ID },
    { idempotencyKey },
  );
  raw("withdraw", payment);
  note(`Invoice ${INVOICE_ID}: 1 USDT to \`${recipient}\`, Idempotency-Key \`${idempotencyKey}\`, \`${payment.correlation_id}\`.`);

  const status = await follow(api, payment.correlation_id, 15 * 60_000);
  raw("status", status);
  if (status.type !== "withdraw" || status.status !== "SUCCESS")
    throw new StepFailed(`The withdrawal ended ${status.status}: ${status.failure_code ?? "no code"}`);
  const { amount_out, intent_hash, tx_hash, destination_tx_hash } = status.details;
  note(`Settled. Delivered: ${amount_out ? `${formatUnits(BigInt(amount_out), usdt.decimals)} USDT` : "not stated"}.`);
  if (intent_hash) note(`Intent hash: \`${intent_hash}\`.`);
  const bscHash = destination_tx_hash ?? (tx_hash?.startsWith("0x") ? tx_hash : undefined);
  note(
    bscHash
      ? `BSC payout: [${bscHash}](https://bscscan.com/tx/${bscHash}).`
      : `The API reported no BSC tx hash. Supplier on BscScan: https://bscscan.com/address/${recipient}#tokentxns`,
  );

  // PENDING only means no published checkpoint covers the receipt yet.
  const deadline = Date.now() + 10 * 60_000;
  let item = await api.getReceipt(agentId, payment.correlation_id);
  while (item.status === "PENDING" && Date.now() < deadline) {
    await sleep(10_000);
    item = await api.getReceipt(agentId, payment.correlation_id);
  }
  raw("receipt_item", item);
  const receipt = need(item.receipt, `No receipt to verify: its status is ${item.status}.`);

  const readTile = logTileReader(LOG_URL);
  for (;;) {
    const trusted = await fetchWitnessCheckpoint(DEFAULT_BASE_URL, ORIGIN, WITNESS_PUBLIC_KEY);
    try {
      const verified = await verifyPaymentReceipt(receipt, {
        origin: ORIGIN,
        trusted,
        readTile,
        expect: { recipient, asset: usdt.asset_id, amount, reference: INVOICE_ID, chain: "bsc" },
      });
      raw("verified", verified);
      note(`verifyPaymentReceipt: valid. Settled ${verified.settledAt}, log leaf ${verified.leafIndex}.`);
      return;
    } catch (error) {
      // The witness head is older than the receipt: fetch a newer one. Anything else is a real failure.
      if (!(error instanceof ReceiptNotCoveredError) || Date.now() > deadline) throw error;
      await sleep(10_000);
    }
  }
});
