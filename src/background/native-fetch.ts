/**
 * Service Worker direct-fetch executor for post-login `amcore-hiro-ts` Store
 * requests (subPlaybackDispatch, /music/fps, bag.xml, SAP, AMP tokens, slots).
 *
 * Uses per-endpoint ephemeral `declarativeNetRequest` session rules to set
 * `User-Agent` and `Cookie` and strip browser `Origin` / `Referer` /
 * `Sec-Fetch-*` / `Sec-Ch-Ua*` headers, while `credentials: "omit"` prevents
 * leaking Chrome's own `music.apple.com` cookies into native Store calls.
 *
 * Zero Wisp traffic is used after login.
 */

const NATIVE_RULE_ID_MIN = 2000;
const NATIVE_RULE_ID_MAX = 2999;

const ALLOWED_HOST_SUFFIXES = [".apple.com", ".mzstatic.com"];

const STRIP_HEADERS = [
  "Origin",
  "Referer",
  "Sec-Fetch-Site",
  "Sec-Fetch-Mode",
  "Sec-Fetch-Dest",
  "Sec-Ch-Ua",
  "Sec-Ch-Ua-Mobile",
  "Sec-Ch-Ua-Platform",
] as const;

export interface NativeFetchPayload {
  method: string;
  url: string;
  headers?: Record<string, string>;
  bodyBase64?: string;
}

export interface NativeFetchResult {
  ok: true;
  status: number;
  url: string;
  headers: Array<[string, string]>;
  bodyBase64: string;
}

export interface NativeFetchError {
  ok: false;
  error: string;
}

export type NativeFetchResponse = NativeFetchResult | NativeFetchError;

export function isAllowedAppleHttpsUrl(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  return ALLOWED_HOST_SUFFIXES.some(
    (s) => host.endsWith(s) || host === s.slice(1),
  );
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.byteLength; i += chunk) {
    const slice = bytes.subarray(i, Math.min(bytes.byteLength, i + chunk));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}

interface EndpointSlot {
  ruleId: number;
  signature: string;
  refCount: number;
  waiters: Array<() => void>;
}

const slots = new Map<string, EndpointSlot>();
let nextRuleId = NATIVE_RULE_ID_MIN;
let orphanedRulesCleaned = false;

function allocateRuleId(): number {
  const used = new Set<number>();
  for (const s of slots.values()) used.add(s.ruleId);
  for (let i = 0; i <= NATIVE_RULE_ID_MAX - NATIVE_RULE_ID_MIN; i++) {
    const cand =
      NATIVE_RULE_ID_MIN +
      ((nextRuleId - NATIVE_RULE_ID_MIN + i) %
        (NATIVE_RULE_ID_MAX - NATIVE_RULE_ID_MIN + 1));
    if (!used.has(cand)) {
      nextRuleId = cand + 1;
      return cand;
    }
  }
  throw new Error("native-fetch: exhausted DNR session rule IDs");
}

export async function clearOrphanedNativeRules(): Promise<void> {
  try {
    const existing = await chrome.declarativeNetRequest.getSessionRules();
    const toRemove = existing
      .map((r) => r.id)
      .filter((id) => id >= NATIVE_RULE_ID_MIN && id <= NATIVE_RULE_ID_MAX);
    if (toRemove.length > 0) {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: toRemove,
      });
    }
  } catch {
    // ignore cleanup failures
  }
  slots.clear();
  orphanedRulesCleaned = true;
}

function buildDnrRule(
  ruleId: number,
  urlFilter: string,
  userAgent: string,
  cookie: string,
): chrome.declarativeNetRequest.Rule {
  const requestHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [];
  if (userAgent) {
    requestHeaders.push({
      header: "User-Agent",
      operation: chrome.declarativeNetRequest.HeaderOperation.SET,
      value: userAgent,
    });
  }
  if (cookie) {
    requestHeaders.push({
      header: "Cookie",
      operation: chrome.declarativeNetRequest.HeaderOperation.SET,
      value: cookie,
    });
  }
  for (const headerName of STRIP_HEADERS) {
    requestHeaders.push({
      header: headerName,
      operation: chrome.declarativeNetRequest.HeaderOperation.REMOVE,
    });
  }

  return {
    id: ruleId,
    priority: 1,
    action: {
      type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
      requestHeaders,
    },
    condition: {
      urlFilter,
      initiatorDomains: [chrome.runtime.id],
      resourceTypes: [
        chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
      ],
    },
  };
}

async function acquireEndpointRule(
  urlFilter: string,
  userAgent: string,
  cookie: string,
): Promise<() => Promise<void>> {
  if (!orphanedRulesCleaned) {
    await clearOrphanedNativeRules();
  }

  const signature = `${userAgent}\0${cookie}`;

  for (;;) {
    const existing = slots.get(urlFilter);
    if (!existing) {
      const ruleId = allocateRuleId();
      const slot: EndpointSlot = {
        ruleId,
        signature,
        refCount: 1,
        waiters: [],
      };
      slots.set(urlFilter, slot);
      try {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: [ruleId],
          addRules: [buildDnrRule(ruleId, urlFilter, userAgent, cookie)],
        });
      } catch (err) {
        slots.delete(urlFilter);
        throw err;
      }
      return () => releaseEndpointRule(urlFilter, slot);
    }

    if (existing.signature === signature) {
      existing.refCount++;
      return () => releaseEndpointRule(urlFilter, existing);
    }

    // Wait for concurrent requests using different UA/Cookie on the same path to finish.
    await new Promise<void>((resolve) => {
      existing.waiters.push(resolve);
    });
  }
}

async function releaseEndpointRule(
  urlFilter: string,
  slot: EndpointSlot,
): Promise<void> {
  slot.refCount--;
  if (slot.refCount > 0) return;

  if (slots.get(urlFilter) === slot) {
    slots.delete(urlFilter);
  }
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [slot.ruleId],
    });
  } catch {
    // ignore rule removal failures
  }
  const waiters = slot.waiters.splice(0, slot.waiters.length);
  for (const wake of waiters) wake();
}

export async function executeNativeFetch(
  payload: NativeFetchPayload,
): Promise<NativeFetchResponse> {
  if (!isAllowedAppleHttpsUrl(payload.url)) {
    return {
      ok: false,
      error: `native-fetch: refused disallowed URL ${payload.url}`,
    };
  }

  const parsedUrl = new URL(payload.url);
  const urlFilter = `||${parsedUrl.hostname}${parsedUrl.pathname}`;

  let userAgent = "";
  let cookie = "";
  const fetchHeaders: Record<string, string> = {};

  if (payload.headers) {
    for (const [k, v] of Object.entries(payload.headers)) {
      const low = k.toLowerCase();
      if (low === "user-agent") {
        userAgent = v;
      } else if (low === "cookie") {
        cookie = v;
      } else if (
        low === "host" ||
        low === "content-length" ||
        low === "connection" ||
        low === "accept-encoding"
      ) {
        // Managed by the browser network stack.
      } else {
        fetchHeaders[k] = v;
      }
    }
  }

  const release = await acquireEndpointRule(urlFilter, userAgent, cookie);
  try {
    const body = payload.bodyBase64
      ? decodeBase64(payload.bodyBase64)
      : undefined;

    const resp = await fetch(payload.url, {
      method: payload.method || "GET",
      headers: fetchHeaders,
      body,
      credentials: "omit",
      redirect: "follow",
    });

    const finalUrl = resp.url || payload.url;
    if (!isAllowedAppleHttpsUrl(finalUrl)) {
      return {
        ok: false,
        error: `native-fetch: redirect left allowed Apple hosts (${finalUrl})`,
      };
    }

    const bytes = new Uint8Array(await resp.arrayBuffer());
    const headers: Array<[string, string]> = [];
    resp.headers.forEach((value, key) => {
      headers.push([key.toLowerCase(), value]);
    });

    return {
      ok: true,
      status: resp.status,
      url: finalUrl,
      headers,
      bodyBase64: encodeBase64(bytes),
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    await release();
  }
}
