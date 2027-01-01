// A software passkey for the day-1 spike: a P-256 key from .env that signs WebAuthn assertions.
// It reports "user verified" without asking anyone, so it is for this throwaway owner only.
// The dashboard must use a real passkey in the owner's browser.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import type { GenerateIntentResponse, OwnerWallet, SignedData } from "@near-intents-agent-api/sdk";

// example.com is reserved, so this site can never belong to anyone.
const RP_ID = "shieldtreasury.example.com";
const ORIGIN = `https://${RP_ID}`;

type WebauthnIntent = Extract<GenerateIntentResponse["intent"], { standard: "webauthn" }>;
const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest();

/** A new private key as base64url PKCS#8, the format of OWNER_PASSKEY_PRIVATE_KEY. */
export function newPasskeyPrivateKey(): string {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return privateKey.export({ format: "der", type: "pkcs8" }).toString("base64url");
}

export function softwarePasskey(pkcs8: string) {
  const privateKey = createPrivateKey({ key: Buffer.from(pkcs8, "base64url"), format: "der", type: "pkcs8" });
  if (privateKey.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw new Error("The passkey must be a P-256 key.");
  const spki = createPublicKey(privateKey).export({ format: "der", type: "spki" });
  const credentialId = sha256(spki).toString("base64url"); // derived, so .env holds only the key

  const owner: OwnerWallet = {
    type: "passkey",
    credential_id: credentialId,
    public_key: spki.toString("base64url"),
    rp_id: RP_ID,
    origin: ORIGIN,
  };

  function signIntent(intent: WebauthnIntent): SignedData {
    const { challenge, rpId, allowCredentials } = intent.payload;
    if (rpId !== RP_ID || !allowCredentials.some((credential) => credential.id === credentialId))
      throw new Error("The request is for another passkey. Nothing was signed.");

    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge, origin: ORIGIN, crossOrigin: false }));
    // rpIdHash (32) | flags: user present + user verified | signature counter (4, always zero)
    const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([0x05]), Buffer.alloc(4)]);
    const signature = sign("sha256", Buffer.concat([authenticatorData, sha256(clientData)]), privateKey); // DER
    return {
      ...intent,
      credential: {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: clientData.toString("base64url"),
          authenticatorData: authenticatorData.toString("base64url"),
          signature: signature.toString("base64url"),
        },
        clientExtensionResults: {},
      },
    };
  }

  return { owner, signIntent };
}
