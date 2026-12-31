export class AuthRequiredError extends Error {
  code: string;
  constructor(message = "authentication required", code = "auth_required") {
    super(message);
    this.name = "AuthRequiredError";
    this.code = code;
  }
}

export class SudoRequiredError extends AuthRequiredError {
  constructor() {
    super("sudo password required", "sudo_required");
    this.name = "SudoRequiredError";
  }
}

export class ApiError extends Error {
  status: number;
  code?: string;
  retryAfter?: number;
  constructor(status: number, message: string, code?: string, retryAfter?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

type AuthLostHandler = (code: string) => void;

let authLostHandler: AuthLostHandler | null = null;

export function setAuthLostHandler(handler: AuthLostHandler | null) {
  authLostHandler = handler;
}

const AUTH_ENDPOINTS = new Set([
  "/api/sudo/unlock",
  "/api/passkeys/login/begin",
  "/api/passkeys/login/finish",
]);

async function parseResp<T>(path: string, resp: Response): Promise<T> {
  const text = await resp.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }
  if (!resp.ok) {
    const code = typeof data.code === "string" ? data.code : undefined;
    const message =
      typeof data.error === "string" && data.error ? data.error : `HTTP ${resp.status}`;

    if (resp.status === 401) {
      if (code === "sudo_required") {
        throw new SudoRequiredError();
      }
      if (code === "auth_required" || !AUTH_ENDPOINTS.has(path)) {
        authLostHandler?.("auth_required");
        throw new AuthRequiredError(message, "auth_required");
      }
    }

    const retryHeader = resp.headers.get("Retry-After");
    const retrySec = retryHeader ? Number.parseInt(retryHeader, 10) : Number.NaN;
    const retryAfter = Number.isFinite(retrySec) && retrySec > 0 ? retrySec : undefined;

    throw new ApiError(resp.status, message, code, retryAfter);
  }
  return data as T;
}

export async function apiGet<T>(path: string): Promise<T> {
  const resp = await fetch(path, {
    method: "GET",
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  return parseResp<T>(path, resp);
}

export async function apiPost<T = Record<string, unknown>>(
  path: string,
  body?: unknown,
): Promise<T> {
  const resp = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-Citrine": "1",
      Accept: "application/json",
    },
    body: body === undefined ? "{}" : JSON.stringify(body),
  });
  return parseResp<T>(path, resp);
}
