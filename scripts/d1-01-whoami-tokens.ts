// Day 1, script 1: the partner key works, and USDT on BSC is in the token list.
import { makeApi, saveState, step, StepFailed } from "./lib/d1.ts";

await step("d1-01", "Partner key check and token list.", async ({ raw, note }) => {
  const api = makeApi();

  const network = await api.getNetwork();
  raw("network", network);
  note(`Network: ${network.status.overall}. Owner types accepted: ${network.supported_owner_types.join(", ")}.`);

  raw("whoami", await api.whoami());
  note("whoami: the API key is valid.");

  const tokens = await api.getTokens();
  const onBsc = tokens.filter((token) => token.blockchain === "bsc");
  raw("token_count", tokens.length);
  raw("bsc_tokens", onBsc);

  const matches = onBsc.filter((token) => token.symbol.toUpperCase() === "USDT");
  const [usdt] = matches;
  if (!usdt || matches.length > 1)
    throw new StepFailed(`Expected one USDT on BSC, found ${matches.length}: ${matches.map((t) => t.asset_id).join(", ")}`);

  saveState({ usdt: { asset_id: usdt.asset_id, decimals: usdt.decimals } });
  note(`USDT on BSC: asset id \`${usdt.asset_id}\`, ${usdt.decimals} decimals, price ${usdt.price ?? "unknown"} USD.`);
});
