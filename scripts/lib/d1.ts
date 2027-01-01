// Shared helpers for the day-1 scripts: client, config, state, raw output and the findings log.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  AgentApiError,
  AgentApiRequestError,
  createAgentApi,
  type StatusResponse,
} from "@near-intents-agent-api/sdk";
import { isAddress, parseUnits } from "viem";

/** Thrown when a step did not do what the plan says. The script stops; nothing works around it. */
export class StepFailed extends Error {
  override name = "StepFailed";
}

export function env(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new StepFailed(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return value;
}

export const makeApi = () => createAgentApi({ apiKey: env("NEAR_INTENTS_AGENT_API_KEY") });

/** Policy destinations compare EVM addresses in lowercase hex. */
export function supplierAddress(): `0x${string}` {
  const address = env("SUPPLIER_BSC_ADDRESS");
  if (!isAddress(address, { strict: false })) throw new StepFailed("SUPPLIER_BSC_ADDRESS is not an EVM address.");
  return address.toLowerCase() as `0x${string}`;
}

export function ownerKey(): `0x${string}` {
  const key = env("OWNER_EVM_PRIVATE_KEY");
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new StepFailed("OWNER_EVM_PRIVATE_KEY must be 0x plus 64 hex characters.");
  return key as `0x${string}`;
}

/** Every amount that really moves must stay under 10 USDT. */
export function liveAmount(usdt: string, decimals: number): string {
  const atomic = parseUnits(usdt, decimals);
  if (atomic <= 0n || atomic >= parseUnits("10", decimals)) throw new StepFailed(`${usdt} USDT is not under the 10 USDT limit.`);
  return atomic.toString();
}

// State passed between scripts. It holds the grant token, so it lives in gitignored .secrets/.
type State = {
  usdt?: { asset_id: string; decimals: number };
  create?: {
    idempotencyKey: string;
    grantToken: string;
    grantExpiresAt: string;
    agentId?: string;
    correlationId?: string;
    live?: boolean;
  };
  deposit?: { idempotencyKey: string; correlationId?: string; credited?: boolean };
  dryRunsPassed?: boolean;
};
const STATE_FILE = ".secrets/d1-state.json";

export function loadState(): State {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State) : {};
}

export function saveState(patch: State): State {
  mkdirSync(".secrets", { recursive: true, mode: 0o700 });
  const next = { ...loadState(), ...patch };
  writeFileSync(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return next;
}

export function need<T>(value: T | undefined | null, message: string): T {
  if (value === undefined || value === null) throw new StepFailed(message);
  return value;
}

/** The agent, its grant-bound client and the asset, once script 2 has finished. */
export function liveAgent() {
  const state = loadState();
  const usdt = need(state.usdt, "Run d1:01 first.");
  const create = need(state.create, "Run d1:02 first.");
  if (!create.live) throw new StepFailed("The agent is not live yet. Run d1:02 to the end first.");
  const agentId = need(create.agentId, "Run d1:02 first.");
  const api = makeApi();
  return { state, usdt, agentId, api, assistant: api.forGrant(create.grantToken) };
}

function redact(json: string): string {
  const secrets = [
    process.env.NEAR_INTENTS_AGENT_API_KEY?.trim(),
    process.env.OWNER_EVM_PRIVATE_KEY?.trim(),
    loadState().create?.grantToken,
  ];
  return secrets.reduce<string>((text, secret) => (secret ? text.replaceAll(secret, "[redacted]") : text), json);
}

const describeError = (error: unknown) =>
  error instanceof AgentApiError
    ? {
        name: error.name,
        status: error.status,
        code: error.code,
        layer: error.layer,
        title: error.title,
        detail: error.detail,
        retryable: error.retryable,
        requestId: error.requestId,
        errors: error.errors,
      }
    : error instanceof Error
      ? { name: error.name, message: error.message, cause: String(error.cause ?? "") }
      : { message: String(error) };

export type Run = {
  /** Keep a raw API response under this name in the output file. */
  raw(name: string, value: unknown): void;
  /** Print a line and add it to this script's FINDINGS.md entry. */
  note(line: string): void;
};

/** Runs one script. Raw output and a dated FINDINGS.md entry are written on success and failure. */
export async function step(id: string, title: string, body: (run: Run) => Promise<void>): Promise<void> {
  const startedAt = new Date().toISOString();
  const raw: Record<string, unknown> = {};
  const notes: string[] = [];
  let failure: unknown;
  try {
    await body({
      raw: (name, value) => void (raw[name] = value),
      note: (line) => {
        console.log(line);
        notes.push(line);
      },
    });
  } catch (error) {
    failure = error;
    raw.error = describeError(error);
  }

  mkdirSync("findings", { recursive: true });
  const file = `findings/${id}-${startedAt.replaceAll(":", "").slice(0, 17)}Z.json`;
  const body_ = JSON.stringify(
    { script: id, started_at: startedAt, finished_at: new Date().toISOString(), ok: !failure, raw },
    (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
    2,
  );
  writeFileSync(file, `${redact(body_)}\n`);

  const problem =
    failure instanceof AgentApiError
      ? `${failure.code} (HTTP ${failure.status}, layer ${failure.layer}, request ${failure.requestId})`
      : failure instanceof Error
        ? failure.message
        : String(failure);
  const lines = [
    "",
    `## ${startedAt} · ${id} · ${failure ? "FAILED" : "PASSED"}`,
    "",
    title,
    "",
    ...notes.map((note) => `- ${note}`),
    ...(failure ? [`- **Failed:** ${problem}`] : []),
    `- Raw output: [${file}](${file})`,
    "",
  ];
  appendFileSync("FINDINGS.md", redact(lines.join("\n")));

  if (failure) {
    console.error(`\nSTOPPED at ${id}: ${redact(problem)}`);
    if (failure instanceof AgentApiRequestError)
      console.error("The request may have reached the API. Re-running this script repeats the same Idempotency-Key.");
    console.error(`Details: ${file}`);
    process.exitCode = 1;
  } else {
    console.log(`\n${id} passed. Raw output: ${file}`);
  }
}

// UNCERTAIN means "not proven yet": keep polling the same correlation_id, never send again.
// PENDING_APPROVAL is left out on purpose: owner_approval is off, so it would be a failure here.
const MOVING = new Set(["PROCESSING", "QUEUED", "PENDING_DEPOSIT", "UNCERTAIN"]);

export async function follow(
  api: ReturnType<typeof makeApi>,
  correlationId: string,
  timeoutMs: number,
): Promise<StatusResponse> {
  const deadline = Date.now() + timeoutMs;
  let last = "";
  while (Date.now() < deadline) {
    const status = await api.getStatus(correlationId, { waitMs: 30_000 });
    if (status.status !== last) console.log(`  ${new Date().toISOString()} ${correlationId}: ${status.status}`);
    last = status.status;
    if (!MOVING.has(status.status)) return status;
  }
  throw new StepFailed(`${correlationId} is still ${last} after ${timeoutMs / 60_000} minutes. Re-run to keep following it.`);
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
