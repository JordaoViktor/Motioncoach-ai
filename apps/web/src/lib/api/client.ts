import type { ZodType } from "zod";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code: string,
    public readonly requestId: string | null,
    public readonly retryAfterMs: number | null,
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export function apiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL ?? "";
  return configured.replace(/\/$/, "");
}

export function apiUrl(path: string): string {
  return `${apiBaseUrl()}${path}`;
}

export interface ApiFetchOptions<T> {
  method?: string;
  body?: unknown;
  schema?: ZodType<T>;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export async function apiFetch<T>(
  path: string,
  options: ApiFetchOptions<T> = {},
): Promise<{ data: T; response: Response }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  try {
    const response = await fetch(apiUrl(path), {
      method: options.method ?? "GET",
      credentials: "include",
      headers: {
        Accept: "application/json",
        ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...options.headers,
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    const retryAfterHeader = response.headers.get("Retry-After");
    const retryAfterMs = retryAfterHeader
      ? Math.max(0, Number(retryAfterHeader) * 1000) || null
      : null;

    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = text;
      }
    }

    if (!response.ok) {
      const errObj =
        payload && typeof payload === "object" && "error" in payload
          ? (payload as { error: Record<string, unknown> }).error
          : null;
      const code =
        (errObj && typeof errObj.code === "string" && errObj.code) ||
        `http_${response.status}`;
      const message =
        (errObj && typeof errObj.message === "string" && errObj.message) ||
        (typeof payload === "string" && payload) ||
        `Request failed with status ${response.status}`;
      const requestId =
        errObj && typeof errObj.requestId === "string" ? errObj.requestId : null;
      throw new ApiError(
        message,
        response.status,
        code,
        requestId,
        retryAfterMs,
        payload,
      );
    }

    if (options.schema) {
      const parsed = options.schema.safeParse(payload);
      if (!parsed.success) {
        throw new ApiError(
          `Invalid API response: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
          response.status,
          "invalid_response",
          null,
          null,
          parsed.error.issues,
        );
      }
      return { data: parsed.data, response };
    }
    return { data: payload as T, response };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new ApiError("Request timed out", 0, "timeout", null, null);
    }
    throw new ApiError(
      error instanceof Error ? error.message : "Network error",
      0,
      "network_error",
      null,
      null,
    );
  } finally {
    clearTimeout(timeout);
  }
}
