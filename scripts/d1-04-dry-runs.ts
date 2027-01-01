// Day 1, script 4: three withdraw dry runs. Nothing moves.
import { createIdempotencyKey } from "@near-intents-agent-api/sdk";
import { formatUnits, parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { liveAgent, saveState, step, StepFailed, supplierAddress } from "./lib/d1.ts";

await step("d1-04", "Withdraw dry runs: allowed, unlisted address, over the per-payment cap.", async ({ raw, note }) => {
  const { usdt, agentId, assistant } = liveAgent();
  const supplier = supplierAddress();
  // A new random address, so it cannot be on the list. Its key is discarded: only ever dry-run it.
  const unlisted = privateKeyToAccount(generatePrivateKey()).address.toLowerCase();

  const cases = [
    { name: "a", what: "1 USDT to the supplier", usdt: "1", recipient: supplier, expected: null },
    { name: "b", what: "1 USDT to an unlisted address", usdt: "1", recipient: unlisted, expected: "policy_destination_denied" },
    { name: "c", what: "15 USDT to the supplier", usdt: "15", recipient: supplier, expected: "policy_transaction_limit_exceeded" },
  ] as const;

  const failures: string[] = [];
  for (const test of cases) {
    const preview = await assistant.withdraw(
      agentId,
      {
        asset: usdt.asset_id,
        amount: parseUnits(test.usdt, usdt.decimals).toString(),
        chain: "bsc",
        recipient: test.recipient,
        dry: true,
      },
      { idempotencyKey: createIdempotencyKey() },
    );
    raw(`${test.name}_preview`, preview);

    const codes = preview.warnings.map((warning) => warning.code as string);
    // high_fee is information about the route, not a rule the live request would fail.
    const ok = test.expected ? codes.includes(test.expected) : codes.every((code) => code === "high_fee");
    if (!ok) failures.push(`(${test.name}) expected ${test.expected ?? "no rule warning"}, got ${codes.join(", ") || "none"}`);

    const out = (preview.quote as { amount_out?: string }).amount_out;
    const fee = preview.fee ? `${preview.fee.amount_usd} USD (${preview.fee.percent}%)` : "not valued";
    note(
      `(${test.name}) ${test.what}: ${ok ? "as expected" : "UNEXPECTED"}. Warnings: ${codes.join(", ") || "none"}. ` +
        `Quoted delivery: ${out ? `${formatUnits(BigInt(out), usdt.decimals)} USDT` : "not stated"}. Fee: ${fee}.`,
    );
  }
  saveState({ dryRunsPassed: failures.length === 0 });
  if (failures.length) throw new StepFailed(failures.join("; "));
});
