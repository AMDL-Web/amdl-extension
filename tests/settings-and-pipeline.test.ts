import { describe, expect, it } from "vitest";
import { AppleApi } from "../src/core/apple-api.ts";
import type { NativeProvider } from "../src/core/native-service.ts";
import { runPipeline } from "../src/core/pipeline.ts";
import { createConsoleLogger } from "../src/core/types.ts";
import {
  DEFAULT_SETTINGS,
  DEFAULT_WISP_URL,
  SETTINGS_SCHEMA_VERSION,
  sanitizeSettings,
} from "../src/shared/settings.ts";

describe("extension settings", () => {
  it("sanitizes unknown/out-of-range fields and drops legacy wrapper fields cleanly", () => {
    const s = sanitizeSettings({
      wrapperUrl: "http://wrapper.lan",
      wrapperToken: "legacy-secret",
      wispUrl: "wss://relay.example.com/wisp/",
      codec: "bogus",
      maxSampleRate: 999999,
      maxBitDepth: 32,
      concurrency: 99,
      lyricsExtras: ["translation", "invalid"],
    });
    expect(s.schemaVersion).toBe(SETTINGS_SCHEMA_VERSION);
    expect(s.wispUrl).toBe("wss://relay.example.com/wisp/");
    expect("wrapperUrl" in s).toBe(false);
    expect("wrapperToken" in s).toBe(false);
    expect(s.codec).toBe(DEFAULT_SETTINGS.codec);
    expect(s.maxSampleRate).toBe(DEFAULT_SETTINGS.maxSampleRate);
    expect(s.maxBitDepth).toBe(DEFAULT_SETTINGS.maxBitDepth);
    expect(s.concurrency).toBe(4);
    expect(s.lyricsExtras).toEqual(["translation"]);
  });

  it("normalizes default or invalid wispUrl to empty string", () => {
    expect(sanitizeSettings({ wispUrl: DEFAULT_WISP_URL }).wispUrl).toBe("");
    expect(sanitizeSettings({ wispUrl: "https://not-ws.example" }).wispUrl).toBe(
      "",
    );
    expect(sanitizeSettings({ wispUrl: "ws://127.0.0.1:8787/wisp/" }).wispUrl).toBe(
      "ws://127.0.0.1:8787/wisp/",
    );
  });
});

describe("zero-config AAC-LC mode validation", () => {
  it("fails immediately with a sign-in error when neither native account nor mediaUserToken is supplied", async () => {
    const appleApi = new AppleApi({
      transport: {
        fetch: async () => {
          throw new Error("should not call network");
        },
      },
      logger: createConsoleLogger("[test]"),
    });

    await expect(
      runPipeline({
        url: "https://music.apple.com/cn/song/1542953977",
        codec: "alac", // forced to aac-lc when signed out
        appleApi,
      }),
    ).rejects.toThrow(/Not signed in to Apple Music/);
  });

  it("forces codec to aac-lc and calls Apple webPlayback directly when mediaUserToken is provided without native account", async () => {
    const seenUrls: { url: string; userToken: string | null }[] = [];
    const fakeTransport = {
      async fetch(url: string, init?: RequestInit): Promise<Response> {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seenUrls.push({
          url,
          userToken:
            headers["X-Apple-Music-User-Token"] ??
            headers["Media-User-Token"] ??
            null,
        });
        if (url.includes("/v1/catalog/cn/songs/1542953977")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "1542953977",
                  type: "songs",
                  attributes: {
                    name: "One Last Kiss",
                    artistName: "Utada",
                    albumName: "One Last Kiss",
                    trackNumber: 1,
                    discNumber: 1,
                    hasLyrics: false,
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (url.includes("MZPlay.woa/wa/webPlayback")) {
          return new Response(
            JSON.stringify({ failureType: "2002" }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    };

    const appleApi = new AppleApi({
      transport: fakeTransport,
      getDeveloperToken: async () => "fake-jwt-token",
    });

    await expect(
      runPipeline({
        url: "https://music.apple.com/cn/song/1542953977",
        codec: "alac", // must be forced to aac-lc without native account
        mediaUserToken: "fake-mut",
        embedCover: false,
        embedLyrics: false,
        appleApi,
      }),
    ).rejects.toThrow(/failureType 2002/);

    const wpCall = seenUrls.find((c) => c.url.includes("webPlayback"));
    expect(wpCall).toBeDefined();
    expect(wpCall?.userToken).toBe("fake-mut");
  });

  it("uses nativeProvider.dispatch for Hi-Res ALAC when signed in", async () => {
    const dispatchCalls: { adamId: string; storefront?: string }[] = [];
    const fakeNative: NativeProvider = {
      hasAccount: () => true,
      async dispatch(adamId, storefront) {
        dispatchCalls.push({ adamId, storefront });
        throw new Error("dispatch-reached");
      },
      async getFairPlayKey() {
        throw new Error("unexpected");
      },
      async prepareKeys() {
        return new Map();
      },
      async getMediaUserToken() {
        return null;
      },
    };

    const fakeTransport = {
      async fetch(url: string): Promise<Response> {
        if (url.includes("/v1/catalog/jp/songs/1760452193")) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "1760452193",
                  type: "songs",
                  attributes: {
                    name: "BIBBIDIBA",
                    artistName: "Hoshimachi Suisei",
                    albumName: "BIBBIDIBA",
                    trackNumber: 1,
                    discNumber: 1,
                    hasLyrics: false,
                    audioTraits: ["lossless", "hi-res-lossless"],
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("not found", { status: 404 });
      },
    };

    const appleApi = new AppleApi({
      transport: fakeTransport,
      getDeveloperToken: async () => "fake-jwt-token",
    });

    await expect(
      runPipeline({
        url: "https://music.apple.com/jp/song/1760452193",
        codec: "alac",
        maxSampleRate: 192000,
        embedCover: false,
        embedLyrics: false,
        appleApi,
        nativeProvider: fakeNative,
      }),
    ).rejects.toThrow(/no enhanced hls manifest/);

    expect(dispatchCalls).toEqual([{ adamId: "1760452193", storefront: "jp" }]);
  });
});
