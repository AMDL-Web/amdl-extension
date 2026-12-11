/**
 * `amcore-hiro-ts` `HttpClient` adapter for Chrome extension contexts
 * (Offscreen Document / Options) that executes post-login Apple Store requests
 * directly via the extension Service Worker (`sw-native-fetch` + ephemeral DNR
 * `User-Agent` / `Cookie` rules).
 *
 * Never uses Wisp — Wisp is strictly reserved for Apple ID sign-in.
 */

import type { HttpClient, HttpRequest, HttpResponse } from "amcore-hiro-ts/net";
import type {
  NativeFetchPayload,
  NativeFetchResponse,
} from "../background/native-fetch.ts";

export type NativeFetchDispatcher = (
  payload: NativeFetchPayload,
) => Promise<NativeFetchResponse>;

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunk));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

function decodeBase64(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

const defaultDispatcher: NativeFetchDispatcher = async (payload) => {
  return (await chrome.runtime.sendMessage({
    type: "sw-native-fetch",
    payload,
  })) as NativeFetchResponse;
};

export class ExtensionDirectHttpClient implements HttpClient {
  private readonly dispatch: NativeFetchDispatcher;

  constructor(dispatch: NativeFetchDispatcher = defaultDispatcher) {
    this.dispatch = dispatch;
  }

  async do(req: HttpRequest): Promise<HttpResponse> {
    if (req.signal?.aborted) {
      throw req.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    let bodyBase64: string | undefined;
    if (req.body !== undefined) {
      const bytes =
        typeof req.body === "string"
          ? new TextEncoder().encode(req.body)
          : req.body;
      if (bytes.byteLength > 0) {
        bodyBase64 = encodeBase64(bytes);
      }
    }

    const res = await this.dispatch({
      method: req.method,
      url: req.url,
      headers: req.headers,
      bodyBase64,
    });

    if (req.signal?.aborted) {
      throw req.signal.reason ?? new DOMException("Aborted", "AbortError");
    }

    if (!res || !res.ok) {
      throw new Error(res?.error || `native-fetch failed for ${req.url}`);
    }

    const headers = new Map<string, string[]>();
    for (const [k, v] of res.headers) {
      const low = k.toLowerCase();
      const list = headers.get(low);
      if (list) list.push(v);
      else headers.set(low, [v]);
    }

    const body = decodeBase64(res.bodyBase64);
    req.onProgress?.(body.byteLength, body.byteLength);

    return {
      status: res.status,
      url: res.url,
      headers,
      body,
      via: "direct",
    };
  }
}
