interface JsonCredentialDescriptor {
  type: PublicKeyCredentialType;
  id: string;
  transports?: AuthenticatorTransport[];
}

export interface CreationOptionsJSON {
  publicKey: {
    rp: PublicKeyCredentialRpEntity;
    user: {
      id: string;
      name: string;
      displayName: string;
    };
    challenge: string;
    pubKeyCredParams: PublicKeyCredentialParameters[];
    timeout?: number;
    excludeCredentials?: JsonCredentialDescriptor[];
    authenticatorSelection?: AuthenticatorSelectionCriteria;
    attestation?: AttestationConveyancePreference;
    extensions?: AuthenticationExtensionsClientInputs;
  };
}

export interface RequestOptionsJSON {
  publicKey: {
    challenge: string;
    timeout?: number;
    rpId?: string;
    allowCredentials?: JsonCredentialDescriptor[];
    userVerification?: UserVerificationRequirement;
    extensions?: AuthenticationExtensionsClientInputs;
  };
}

function base64urlToBytes(raw: string): Uint8Array<ArrayBuffer> {
  const norm = raw.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function bytesToBase64url(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function isWebAuthnSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext === true &&
    typeof window.PublicKeyCredential !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.credentials?.create === "function" &&
    typeof navigator.credentials?.get === "function"
  );
}

export function formatPasskeyError(err: unknown, fallback: string): string {
  if (err instanceof DOMException) {
    switch (err.name) {
      case "NotAllowedError":
      case "AbortError":
        return "Passkey prompt was cancelled or timed out.";
      case "InvalidStateError":
        return "This passkey is already registered on this server.";
      case "SecurityError":
        return "Passkeys require your Tailscale HTTPS URL or localhost.";
      case "NotSupportedError":
        return "This browser or authenticator does not support the requested passkey options.";
    }
  }
  if (err instanceof Error && err.message) {
    return err.message;
  }
  return fallback;
}

export function suggestPasskeyName(): string {
  if (typeof navigator === "undefined") return "Passkey";
  const ua = navigator.userAgent || "";
  let os = "";
  if (/iPhone/i.test(ua)) os = "iPhone";
  else if (/iPad/i.test(ua)) os = "iPad";
  else if (/Macintosh|Mac OS X/i.test(ua)) os = "Mac";
  else if (/Android/i.test(ua)) os = "Android";
  else if (/Windows/i.test(ua)) os = "Windows";
  else if (/Linux/i.test(ua)) os = "Linux";

  let browser = "";
  if (/Edg\//i.test(ua)) browser = "Edge";
  else if (/Firefox\//i.test(ua)) browser = "Firefox";
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = "Chrome";
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = "Safari";

  if (os && browser) return `${os} · ${browser}`;
  return os || browser || "Passkey";
}

export async function createPasskeyCredential(options: CreationOptionsJSON): Promise<Record<string, unknown>> {
  const pk = options.publicKey;
  const publicKey: PublicKeyCredentialCreationOptions = {
    rp: pk.rp,
    user: {
      id: base64urlToBytes(pk.user.id),
      name: pk.user.name,
      displayName: pk.user.displayName,
    },
    challenge: base64urlToBytes(pk.challenge),
    pubKeyCredParams: pk.pubKeyCredParams,
    timeout: pk.timeout,
    excludeCredentials: pk.excludeCredentials?.map((c) => ({
      type: c.type,
      id: base64urlToBytes(c.id),
      transports: c.transports,
    })),
    authenticatorSelection: pk.authenticatorSelection,
    attestation: pk.attestation,
    extensions: pk.extensions,
  };

  const cred = (await navigator.credentials.create({ publicKey })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error("No passkey was created.");
  }
  const resp = cred.response as AuthenticatorAttestationResponse;
  const transports = typeof resp.getTransports === "function" ? resp.getTransports() : undefined;

  return {
    id: cred.id,
    rawId: bytesToBase64url(cred.rawId),
    type: cred.type,
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
    clientExtensionResults: cred.getClientExtensionResults(),
    response: {
      attestationObject: bytesToBase64url(resp.attestationObject),
      clientDataJSON: bytesToBase64url(resp.clientDataJSON),
      ...(transports && transports.length > 0 ? { transports } : {}),
    },
  };
}

export async function getPasskeyAssertion(options: RequestOptionsJSON): Promise<Record<string, unknown>> {
  const pk = options.publicKey;
  const publicKey: PublicKeyCredentialRequestOptions = {
    challenge: base64urlToBytes(pk.challenge),
    timeout: pk.timeout,
    rpId: pk.rpId,
    allowCredentials: pk.allowCredentials?.map((c) => ({
      type: c.type,
      id: base64urlToBytes(c.id),
      transports: c.transports,
    })),
    userVerification: pk.userVerification,
    extensions: pk.extensions,
  };

  const cred = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
  if (!cred) {
    throw new Error("No passkey assertion was returned.");
  }
  const resp = cred.response as AuthenticatorAssertionResponse;

  return {
    id: cred.id,
    rawId: bytesToBase64url(cred.rawId),
    type: cred.type,
    ...(cred.authenticatorAttachment ? { authenticatorAttachment: cred.authenticatorAttachment } : {}),
    clientExtensionResults: cred.getClientExtensionResults(),
    response: {
      authenticatorData: bytesToBase64url(resp.authenticatorData),
      clientDataJSON: bytesToBase64url(resp.clientDataJSON),
      signature: bytesToBase64url(resp.signature),
      ...(resp.userHandle && resp.userHandle.byteLength > 0
        ? { userHandle: bytesToBase64url(resp.userHandle) }
        : {}),
    },
  };
}
