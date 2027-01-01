// Day 1, script 2: create the agent and its first grant with one owner signature.
import { isDeepStrictEqual } from "node:util";
import {
  createGrantCredential,
  createIdempotencyKey,
  grantCommitment,
  verifyAgentCreateIntent,
  verifyPasskeyChallenge,
  type Policy,
} from "@near-intents-agent-api/sdk";
import { parseUnits } from "viem";
import { env, follow, loadState, makeApi, need, saveState, sleep, step, StepFailed, supplierAddress } from "./lib/d1.ts";
import { softwarePasskey } from "./lib/passkey.ts";

const GRANT_DAYS = 14; // covers the 15 Jan deadline

await step("d1-02", "Create the agent, its policy and its first grant.", async ({ raw, note }) => {
  const api = makeApi();
  const usdt = need(loadState().usdt, "Run d1:01 first.");
  const supplier = supplierAddress();
  const passkey = softwarePasskey(env("OWNER_PASSKEY_PRIVATE_KEY"));

  const network = await api.getNetwork();
  raw("supported_owner_types", network.supported_owner_types);
  if (!(network.supported_owner_types as string[]).includes("passkey"))
    throw new StepFailed(
      `The API does not accept passkey owners for new agents (owner_type_unsupported). It accepts: ${network.supported_owner_types.join(", ")}.`,
    );

  const policy: Policy = {
    frozen: false,
    actions: ["withdraw"],
    confidential: true,
    owner_approval: false,
    assets: [usdt.asset_id],
    limits: { per_transaction: { [usdt.asset_id]: parseUnits("10", usdt.decimals).toString() } },
    max_actions_per_hour: 5,
    destinations: { mode: "only", list: [{ action: "withdraw", chain: "bsc", address: supplier, memo: null }] },
    budget: { daily_usd: "25", weekly_usd: null, monthly_usd: null },
    timelock_ms: 0,
  };

  // Saved before anything is sent, so a re-run repeats the same request instead of making a second agent.
  const create =
    loadState().create ??
    saveState({
      create: {
        idempotencyKey: createIdempotencyKey(),
        grantToken: createGrantCredential().token,
        grantExpiresAt: new Date(Date.now() + GRANT_DAYS * 86_400_000).toISOString(),
      },
    }).create!;
  if (create.live) throw new StepFailed(`Agent ${create.agentId} is already live. Nothing was sent.`);

  let correlationId = create.correlationId;
  if (!correlationId) {
    const grant = {
      label: "Day 1 invoice worker",
      credential: grantCommitment(create.grantToken),
      expires_at: create.grantExpiresAt,
    };
    const generated = await api.generateIntent(
      { type: "agent_create", name: "ShieldTreasury day 1", owner: passkey.owner, policy, grant },
      { idempotencyKey: create.idempotencyKey },
    );
    raw("generated", generated);

    // A passkey only signs a hash, so recompute it and compare the policy before signing.
    verifyAgentCreateIntent(generated, { grant });
    const shown = generated.preview.policy as Record<string, unknown> | null;
    for (const [field, value] of Object.entries(policy))
      if (!isDeepStrictEqual(shown?.[field], value))
        throw new StepFailed(`The policy to sign differs from the policy requested in "${field}". Nothing was signed.`);

    if (generated.intent.standard !== "webauthn")
      throw new StepFailed(`Expected a webauthn payload, got ${generated.intent.standard}. Nothing was signed.`);
    if (!verifyPasskeyChallenge(generated))
      throw new StepFailed("The passkey challenge does not match the request in the preview. Nothing was signed.");
    const signedData = passkey.signIntent(generated.intent);

    // Saved before submitting: after a lost response, a re-run follows this intent.
    correlationId = generated.correlation_id;
    saveState({ create: { ...create, agentId: generated.agent_id, correlationId } });
    raw(
      "submitted",
      await api.submitIntent({
        type: generated.type,
        correlation_id: correlationId,
        signed_data: signedData,
      }),
    );
    note("The owner passkey (software key, no browser prompt) signed once, covering the policy and the grant.");
  }

  const status = await follow(api, correlationId, 10 * 60_000);
  raw("status", status);
  if (status.status !== "SUCCESS") throw new StepFailed(`agent_create ended ${status.status}: ${status.failure_code ?? "no code"}`);
  const agentId = need(loadState().create?.agentId, "No agent id was saved.");

  // The agent is never refused because of its grant: it is created without one, and grant_install says why.
  if (status.type !== "agent_create") throw new StepFailed(`Expected an agent_create status, got ${status.type}.`);
  const install = status.details.grant_install;
  if (install !== "installed")
    throw new StepFailed(`Agent ${agentId} was created, but its first grant was not installed: ${install ?? "no grant_install reported"}.`);
  note(`First grant installed: \`${status.details.grant?.grant_id ?? "id not reported"}\`.`);

  // The policy is in force only when both are true.
  const deadline = Date.now() + 5 * 60_000;
  let current = await api.getPolicy(agentId);
  while (!(current.status === "APPLIED" && current.provider_policy_synced)) {
    raw("policy", current);
    if (current.status === "FAILED" || Date.now() > deadline)
      throw new StepFailed(`Policy is ${current.status}, provider_policy_synced ${current.provider_policy_synced}.`);
    await sleep(5_000);
    current = await api.getPolicy(agentId);
  }
  raw("policy", current);
  raw("agent", await api.getAgent(agentId));
  const grants = await api.listGrants(agentId);
  raw("grants", grants);
  if (grants.length === 0) throw new StepFailed("The agent is live but has no grant.");

  saveState({ create: { ...loadState().create!, live: true } });
  note(`Agent id: \`${agentId}\`.`);
  note(`Policy revision ${current.revision}: APPLIED, provider_policy_synced true.`);
  if (current.transaction_hash)
    note(`NEAR transaction: [${current.transaction_hash}](https://nearblocks.io/txns/${current.transaction_hash}).`);
  note(`Grant expires ${create.grantExpiresAt}. Its token is in .secrets/d1-state.json, never in findings/.`);
});
