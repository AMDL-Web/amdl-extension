import { describe, expect, it } from "vitest";
import type { DeviceProfileFile, StoreSessionFile } from "amcore-hiro-ts";
import type { HttpClient, HttpRequest, HttpResponse } from "amcore-hiro-ts/net";
import { MemoryStateStore } from "amcore-hiro-ts/store";
import { isAllowedAppleHttpsUrl } from "../src/background/native-fetch.ts";
import { downloadMedia, parseContentRange } from "../src/core/download.ts";
import { ExtensionDirectHttpClient } from "../src/core/extension-http.ts";
import {
  DEFAULT_WISP_URL,
  NativeAccountService,
  normalizeWispUrl,
} from "../src/core/native-service.ts";

function fakeDevice(storefront: string, guid: string): DeviceProfileFile {
  return {
    android_id: "0123456789abcdef",
    device_id: "dev-1",
    store_guid: guid,
    guid,
    storefront,
    user_agent: "Music/6.0 Android/14 model/Pixel 8 build/1447 (dt:66)",
    state: {
      profile: 51,
      profile_data: "00".repeat(60),
      secondary: "11".repeat(272),
      encrypted_seed: "22".repeat(32),
      extra_data: "0000000000000000",
    },
  };
}

function fakeSession(
  dsid: string,
  storefront: string,
  guid: string,
): StoreSessionFile {
  return {
    dsid,
    passwordToken: "tok-test",
    storefront,
    guid,
    cookies: [{ name: "itspod", value: "42", domain: ".apple.com", path: "/" }],
  };
}

describe("download & Content-Range", () => {
  it("parses Content-Range headers", () => {
    expect(parseContentRange("bytes 100-199/1000")).toEqual({
      start: 100,
      end: 199,
      total: 1000,
    });
    expect(parseContentRange("bytes 5-9/*")).toEqual({
      start: 5,
      end: 9,
      total: 0,
    });
    expect(parseContentRange("items 1-2/3")).toBeNull();
  });

  it("downloads multi-range payload in parallel into exact byte order", async () => {
    const payload = new Uint8Array(1000);
    for (let i = 0; i < payload.length; i++) payload[i] = (i * 31) & 0xff;
    let calls = 0;

    const fakeFetch: typeof fetch = async (_url, init) => {
      calls++;
      const range = (init?.headers as Record<string, string> | undefined)
        ?.Range;
      const m = range?.match(/^bytes=(\d+)-(\d+)$/);
      if (!m) return new Response(payload, { status: 200 });
      const start = Number.parseInt(m[1]!, 10);
      const end = Math.min(Number.parseInt(m[2]!, 10), payload.length - 1);
      return new Response(payload.subarray(start, end + 1), {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${payload.length}`,
        },
      });
    };

    const got = await downloadMedia("https://cdn.example/test.mp4", {
      fetchImpl: fakeFetch,
      chunkSize: 256,
      concurrency: 3,
    });
    expect(calls).toBe(4);
    expect(Buffer.from(got).equals(Buffer.from(payload))).toBe(true);
  });
});

describe("ExtensionDirectHttpClient & Apple HTTPS allowlist", () => {
  it("enforces HTTPS Apple/mzstatic host allowlist", () => {
    expect(
      isAllowedAppleHttpsUrl(
        "https://play.itunes.apple.com/WebObjects/MZPlay.woa/wa/subPlaybackDispatch",
      ),
    ).toBe(true);
    expect(
      isAllowedAppleHttpsUrl("https://s.mzstatic.com/skdtool_2021_certbundle.bin"),
    ).toBe(true);
    expect(isAllowedAppleHttpsUrl("http://play.itunes.apple.com/x")).toBe(false);
    expect(isAllowedAppleHttpsUrl("https://evil.example.com/apple.com")).toBe(
      false,
    );
  });

  it("round-trips binary request/response bodies and headers via sw-native-fetch", async () => {
    const seen: { method: string; url: string; bodyBase64?: string }[] = [];
    const client = new ExtensionDirectHttpClient(async (payload) => {
      seen.push({
        method: payload.method,
        url: payload.url,
        bodyBase64: payload.bodyBase64,
      });
      return {
        ok: true,
        status: 200,
        url: payload.url,
        headers: [
          ["Date", "Fri, 11 Dec 2026 18:00:00 GMT"],
          ["Content-Type", "application/json"],
        ],
        bodyBase64: Buffer.from('{"status":0}').toString("base64"),
      };
    });

    const resp = await client.do({
      method: "POST",
      url: "https://play.itunes.apple.com/WebObjects/MZPlay.woa/music/fps",
      headers: {
        "User-Agent": "Music/6.0 Android/14 model/Pixel 8 build/1447 (dt:66)",
        Cookie: "itspod=42",
      },
      body: new Uint8Array([1, 2, 3, 4]),
    });

    expect(resp.via).toBe("direct");
    expect(resp.status).toBe(200);
    expect(resp.headers.get("date")).toEqual(["Fri, 11 Dec 2026 18:00:00 GMT"]);
    expect(new TextDecoder().decode(resp.body)).toBe('{"status":0}');
    expect(seen[0]?.bodyBase64).toBe(
      Buffer.from([1, 2, 3, 4]).toString("base64"),
    );
  });
});

describe("NativeAccountService", () => {
  it("normalizes Wisp URLs with default wss://wisp.amdl.dev/wisp/", () => {
    expect(normalizeWispUrl("")).toBe(DEFAULT_WISP_URL);
    expect(normalizeWispUrl("wss://relay.example.com/wisp/")).toBe(
      "wss://relay.example.com/wisp/",
    );
    expect(() => normalizeWispUrl("https://not-ws.example.com")).toThrow(
      /wss:\/\/ or ws:\/\//,
    );
  });

  it("matches signed-in accounts by storefront and falls back to default", async () => {
    const directCalls: string[] = [];
    const fakeDirectHttp: HttpClient = {
      async do(req: HttpRequest): Promise<HttpResponse> {
        directCalls.push(req.url);
        return {
          status: 200,
          url: req.url,
          headers: new Map(),
          body: new Uint8Array(),
          via: "direct",
        };
      },
    };
    let wispCreated = 0;

    const svc = await NativeAccountService.open({
      http: fakeDirectHttp,
      directHttp: fakeDirectHttp,
      stateStore: new MemoryStateStore(),
      createWispHttp: () => {
        wispCreated++;
        throw new Error("Wisp must never be created outside login");
      },
    });

    expect(svc.hasAccount()).toBe(false);

    const jp = await svc.importAccountBundle({
      device: fakeDevice("143462-1,31", "GUID-JP"),
      session: fakeSession("1001", "143462-1,31", "GUID-JP"),
      username: "jp@example.com",
      setDefault: true,
    });
    const cn = await svc.importAccountBundle({
      device: fakeDevice("143465-2,31", "GUID-CN"),
      session: fakeSession("1002", "143465-2,31", "GUID-CN"),
      username: "cn@example.com",
      setDefault: false,
    });

    expect(svc.hasAccount()).toBe(true);
    expect(jp.country).toBe("jp");
    expect(cn.country).toBe("cn");
    expect(svc.selectSelectorForStorefront("cn")).toBe(cn.id);
    expect(svc.selectSelectorForStorefront("jp")).toBe(jp.id);
    // Unknown storefront falls back to default ("")
    expect(svc.selectSelectorForStorefront("us")).toBe("");
    // Zero Wisp connections were created during account import/selection!
    expect(wispCreated).toBe(0);
    expect(directCalls).toEqual([]);
  });

  it("opens ephemeral Wisp only during login and ALWAYS closes it in finally", async () => {
    let connectUrl = "";
    let closedCount = 0;

    const unusedDirectHttp: HttpClient = {
      async do(): Promise<HttpResponse> {
        throw new Error("direct http should not be called during login");
      },
    };

    const svc = await NativeAccountService.open({
      http: unusedDirectHttp,
      directHttp: unusedDirectHttp,
      stateStore: new MemoryStateStore(),
      createWispHttp: () => ({
        async connect(wispUrl: string) {
          connectUrl = wispUrl;
        },
        close() {
          closedCount++;
        },
        async do(): Promise<HttpResponse> {
          throw new Error("simulated bag failure");
        },
      }),
    });

    const finalState = await svc.startLogin({
      email: "user@example.com",
      password: "secret",
    });

    expect(connectUrl).toBe(DEFAULT_WISP_URL);
    expect(closedCount).toBe(1);
    expect(finalState.status).toBe("error");
    expect(finalState.error).toContain("simulated bag failure");
  });
});
