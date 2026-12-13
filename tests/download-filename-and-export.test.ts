import type { DeviceProfileFile, StoreSessionFile } from "amcore-hiro-ts";
import { describe, expect, it } from "vitest";
import {
  DownloadFilenameRegistry,
  isOwnDownloadItem,
} from "../src/background/download-filename.ts";
import {
  normalizeImportedDeviceProfile,
  parseAccountImportJson,
  serializeAccountExportBundle,
} from "../src/core/account-export.ts";

describe("DownloadFilenameRegistry", () => {
  const ownExtId = "amdl-ext-id-123";
  const blobUrl = "blob:chrome-extension://amdl-ext-id-123/9597fb6c-5673-4ef0-8a45-f110da62079f";
  const filename = "Apple Music/ReoNa/Naked/01. 生命線.m4a";

  it("resolves filename by URL even if onDeterminingFilename fires before bindDownloadId", () => {
    const reg = new DownloadFilenameRegistry();
    reg.registerPending(blobUrl, filename, "uniquify");

    const suggestion = reg.resolveSuggestion(
      { id: 42, url: blobUrl, byExtensionId: ownExtId },
      ownExtId,
    );
    expect(suggestion).toEqual({ filename, conflictAction: "uniquify" });

    // Once bound by resolveSuggestion, subsequent lookups by downloadId also work.
    expect(
      reg.resolveSuggestion(
        { id: 42, url: "blob:other", byExtensionId: ownExtId },
        ownExtId,
      ),
    ).toEqual({ filename, conflictAction: "uniquify" });

    reg.releaseDownloadId(42);
    expect(reg.size).toBe(0);
    expect(
      reg.resolveSuggestion(
        { id: 42, url: blobUrl, byExtensionId: ownExtId },
        ownExtId,
      ),
    ).toBeNull();
  });

  it("ignores downloads initiated by other extensions or by the user directly", () => {
    const reg = new DownloadFilenameRegistry();
    reg.registerPending(blobUrl, filename);

    expect(
      reg.resolveSuggestion(
        { id: 1, url: blobUrl, byExtensionId: "other-extension-id" },
        ownExtId,
      ),
    ).toBeNull();
    expect(
      reg.resolveSuggestion(
        { id: 2, url: "https://example.com/file.zip", byExtensionId: undefined },
        ownExtId,
      ),
    ).toBeNull();
    expect(
      reg.resolveSuggestion(
        {
          id: 3,
          url: "blob:chrome-extension://other-extension-id/9597fb6c-5673-4ef0-8a45-f110da62079f",
          byExtensionId: undefined,
        },
        ownExtId,
      ),
    ).toBeNull();
  });

  it("matches own-origin offscreen <a download> blob URLs when byExtensionId is omitted", () => {
    const reg = new DownloadFilenameRegistry();
    reg.registerPending(blobUrl, filename, "uniquify");

    expect(
      isOwnDownloadItem({ id: 7, url: blobUrl, byExtensionId: undefined }, ownExtId),
    ).toBe(true);
    expect(
      reg.resolveSuggestion(
        { id: 7, url: blobUrl, byExtensionId: undefined },
        ownExtId,
      ),
    ).toEqual({ filename, conflictAction: "uniquify" });

    // Unregistered own-origin blob URLs (e.g. options.html account export) must not be touched.
    expect(
      reg.resolveSuggestion(
        {
          id: 8,
          url: `blob:chrome-extension://${ownExtId}/unregistered-export-uuid`,
          byExtensionId: undefined,
        },
        ownExtId,
      ),
    ).toBeNull();
  });

  it("cleans up on failed download() via releaseUrl", () => {
    const reg = new DownloadFilenameRegistry();
    reg.registerPending(blobUrl, filename);
    reg.bindDownloadId(blobUrl, 99);
    reg.releaseUrl(blobUrl);
    expect(reg.size).toBe(0);
    expect(
      reg.resolveSuggestion(
        { id: 99, url: blobUrl, byExtensionId: ownExtId },
        ownExtId,
      ),
    ).toBeNull();
  });
});

describe("serializeAccountExportBundle", () => {
  const baseDevice: DeviceProfileFile = {
    android_id: "0123456789abcdef",
    device_id: "00000000-0000-4000-8000-000000000001",
    store_guid: "0123456789AB",
    guid: "00112233445566778899aabbccddeeff0011.22334455.66778899.aabbccdd.eeff0011.22334455",
    storefront: "143462-1,31",
    state: {
      profile: "0xffffffffffffffff",
      profile_data: "aa".repeat(60),
      secondary: "bb".repeat(272),
      encrypted_seed: "cc".repeat(32),
      extra_data: "00".repeat(8),
    },
  };
  const baseSession: StoreSessionFile = {
    dsid: "123456789",
    passwordToken: "tok-secret",
    storefront: "143462-1,31",
    guid: baseDevice.guid,
  };

  it("emits raw uint64 max integer 18446744073709551615 for Hiro/AMDL compatibility", () => {
    const rawHex = serializeAccountExportBundle({
      username: "user@example.com",
      device: baseDevice,
      session: baseSession,
    });
    expect(rawHex).toContain('"profile": 18446744073709551615');
    expect(() => JSON.parse(rawHex)).not.toThrow();

    const rawLegacy = serializeAccountExportBundle({
      username: "user@example.com",
      device: {
        ...baseDevice,
        state: { ...baseDevice.state, profile: 0x33 },
      },
      session: baseSession,
    });
    expect(rawLegacy).toContain('"profile": 18446744073709551615');

    // Export -> import (full bundle) -> re-export must preserve exact uint64 max
    // without rounding to 18446744073709552000.
    const parsedBundle = parseAccountImportJson(rawHex) as {
      username?: string;
      device: DeviceProfileFile;
      session: StoreSessionFile;
    };
    expect(parsedBundle.device.state.profile).toBe("0xffffffffffffffff");
    const reExported = serializeAccountExportBundle(parsedBundle);
    expect(reExported).toContain('"profile": 18446744073709551615');
    expect(reExported).not.toContain("18446744073709552000");

    // Standalone device.json import + plain JSON.parse fallback normalization
    const standaloneDeviceJson = JSON.stringify(baseDevice, null, 2).replace(
      '"0xffffffffffffffff"',
      "18446744073709551615",
    );
    const parsedStandalone = parseAccountImportJson(
      standaloneDeviceJson,
    ) as unknown as DeviceProfileFile;
    expect(parsedStandalone.state.profile).toBe("0xffffffffffffffff");

    const plainParsed = JSON.parse(standaloneDeviceJson) as DeviceProfileFile;
    expect(normalizeImportedDeviceProfile(plainParsed).state.profile).toBe(
      "0xffffffffffffffff",
    );
    expect(
      serializeAccountExportBundle({
        username: "user@example.com",
        device: plainParsed,
        session: baseSession,
      }),
    ).toContain('"profile": 18446744073709551615');
  });
});
