# Findings

Dated log of every test against the NEAR Intents Agent API (mainnet). The scripts append their own entries.

## 2027-01-01 · d1-00 · Public pre-check, no API key · BLOCKED

Two public endpoints, read with curl before any script was run. No key was used and no funds moved.

- `GET /v1/network`: overall status `operational`.
- **Blocker:** `supported_owner_types` is `["near", "passkey"]`. EVM owners are not enabled, so `agent_create` with an EVM owner is documented to fail with `owner_type_unsupported` (400). Not attempted live. Script 2 as planned (owner = `OWNER_EVM_PRIVATE_KEY`) cannot pass.
- `GET /v1/tokens`: USDT on BSC is listed. Asset id `nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near`, **18 decimals** (the USDT on NEAR entry in the docs has 6).
- A second BSC entry, `nep245:v2_1.omni.hot.tg:56_2CMMyVTGZkeyNZTSvS5sarzfir6g`, has the symbol `USDT(DEPRECATED)`. Script 1 matches the symbol exactly, so it does not pick this one.
- Raw output: [network](findings/d1-00-network-public.json), [USDT on BSC, filtered from the token list](findings/d1-00-bsc-usdt-public.json)

Scripts d1-01 to d1-05: written and typechecked, **not run** against the API. There are no transaction hashes yet.
