import {
  createHash,
  createSign,
  generateKeyPairSync,
  randomBytes,
} from "node:crypto";
import { type CBORType, encodeCBOR } from "@levischuck/tiny-cbor";

const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sha256 = (b: Uint8Array | string) =>
  createHash("sha256").update(b).digest();

// Authenticator data flags: user present, user verified, attested credential data.
const UP = 0x01;
const UV = 0x04;
const AT = 0x40;

/**
 * A software authenticator holding one P-256 credential for `rpId`, with
 * attestation "none". Ported from the phase 4 research's `p4-passkey.mjs`.
 */
export function softAuthenticator(rpId: string): {
  register(challenge: string, origin: string): object;
  assert(
    challenge: string,
    origin: string,
    opts?: { userVerified?: boolean },
  ): object;
} {
  const { publicKey, privateKey } = generateKeyPairSync("ec", {
    namedCurve: "P-256",
  });
  const jwk = publicKey.export({ format: "jwk" });
  const credId = randomBytes(16);
  const cose = encodeCBOR(
    new Map<string | number, CBORType>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, Buffer.from(jwk.x ?? "", "base64url")],
      [-3, Buffer.from(jwk.y ?? "", "base64url")],
    ]),
  );
  let counter = 0;
  const clientData = (type: string, challenge: string, origin: string) =>
    Buffer.from(
      JSON.stringify({ type, challenge, origin, crossOrigin: false }),
    );
  const credential = (response: Record<string, unknown>) => ({
    id: b64u(credId),
    rawId: b64u(credId),
    type: "public-key",
    clientExtensionResults: {},
    authenticatorAttachment: "platform",
    response,
  });
  return {
    register(challenge, origin) {
      const len = Buffer.alloc(2);
      len.writeUInt16BE(credId.length);
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([UP | UV | AT]),
        Buffer.alloc(4),
        Buffer.alloc(16),
        len,
        credId,
        Buffer.from(cose),
      ]);
      const attestationObject = encodeCBOR(
        new Map<string | number, CBORType>([
          ["fmt", "none"],
          ["attStmt", new Map()],
          ["authData", authData],
        ]),
      );
      return credential({
        clientDataJSON: b64u(clientData("webauthn.create", challenge, origin)),
        attestationObject: b64u(attestationObject),
        transports: ["internal"],
      });
    },
    assert(challenge, origin, opts = {}) {
      const cd = clientData("webauthn.get", challenge, origin);
      counter += 1;
      const count = Buffer.alloc(4);
      count.writeUInt32BE(counter);
      const flags = opts.userVerified === false ? UP : UP | UV;
      const authData = Buffer.concat([
        sha256(rpId),
        Buffer.from([flags]),
        count,
      ]);
      const signature = createSign("SHA256")
        .update(Buffer.concat([authData, sha256(cd)]))
        .sign(privateKey);
      return credential({
        clientDataJSON: b64u(cd),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
      });
    },
  };
}
