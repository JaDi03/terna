export type PasskeyProblem = "unsupported" | "no-secret" | "dismissed" | "failed";

export class PasskeyError extends Error {
  readonly problem: PasskeyProblem;

  constructor(problem: PasskeyProblem, cause?: unknown) {
    super(`passkey: ${problem}`, { cause });
    this.problem = problem;
  }
}

/** Fixed forever: the passkey answers another input with another secret, and so other keys. */
const SECRET_INPUT = new TextEncoder().encode("terna/passkey-secret/v1");
const secretRequest = { prf: { eval: { first: SECRET_INPUT } } };
const random = (size: number) => crypto.getRandomValues(new Uint8Array(size));

function secretOf(credential: PublicKeyCredential): Uint8Array<ArrayBuffer> | null {
  const secret = credential.getClientExtensionResults().prf?.results?.first;
  if (!secret) return null;
  return secret instanceof ArrayBuffer
    ? new Uint8Array(secret)
    : new Uint8Array(secret.buffer, secret.byteOffset, secret.byteLength).slice();
}

async function ask(request: () => Promise<Credential | null>): Promise<PublicKeyCredential> {
  if (!("PublicKeyCredential" in window)) throw new PasskeyError("unsupported");
  let credential: Credential | null;
  try {
    credential = await request();
  } catch (error) {
    // The browser reports a closed prompt, a timeout and "no passkey here" with the same name
    const dismissed = error instanceof DOMException && error.name === "NotAllowedError";
    throw new PasskeyError(dismissed ? "dismissed" : "failed", error);
  }
  if (!(credential instanceof PublicKeyCredential)) throw new PasskeyError("failed");
  return credential;
}

/** Asks for a passkey of this site and returns the secret only that passkey can produce. */
export async function signIn(allow?: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const credential = await ask(() =>
    navigator.credentials.get({
      publicKey: {
        challenge: random(32),
        userVerification: "required",
        allowCredentials: allow ? [{ type: "public-key", id: allow }] : [],
        extensions: secretRequest,
      },
    }),
  );
  const secret = secretOf(credential);
  if (!secret) throw new PasskeyError("no-secret");
  return secret;
}

/** Creates the company's passkey, listed under its name. Some passkeys only give their secret on a second request. */
export async function createPasskey(company: string): Promise<Uint8Array<ArrayBuffer>> {
  const credential = await ask(() =>
    navigator.credentials.create({
      publicKey: {
        rp: { name: "Terna" },
        user: { id: random(16), name: company, displayName: company },
        challenge: random(32),
        pubKeyCredParams: [
          { type: "public-key", alg: -7 },
          { type: "public-key", alg: -257 },
        ],
        authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
        extensions: secretRequest,
      },
    }),
  );
  if (!credential.getClientExtensionResults().prf?.enabled) throw new PasskeyError("no-secret");
  return secretOf(credential) ?? (await signIn(new Uint8Array(credential.rawId)));
}
