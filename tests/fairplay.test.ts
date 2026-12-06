import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WebCryptoFairPlayDecryptor,
  decryptFairPlayInPlace,
  formatCompactAesCbcJson,
  parseFairPlayTemplate,
} from "../src/core/fairplay.ts";
import { decryptSampleX86 } from "../src/core/fairplay/aes-extract.ts";
import type { ParsedFragment } from "../src/core/mp4/fragments.ts";

const GOLDEN_JSON = readFileSync(
  path.resolve("tests/fixtures/fairplay/track_1720704575_s1.json"),
  "utf8",
);
const GOLDEN_CT = new Uint8Array(
  readFileSync(path.resolve("tests/fixtures/fairplay/track_1720704575_s1.ct")),
);
const GOLDEN_PT = new Uint8Array(
  readFileSync(path.resolve("tests/fixtures/fairplay/track_1720704575_s1.pt")),
);

describe("FairPlay WebCrypto AES-128-CBC & x86 extraction", () => {
  it("extracts and self-verifies AES-128-CBC key/IV from legacy x86 golden vector", async () => {
    const parsed = await parseFairPlayTemplate(GOLDEN_JSON);
    expect(parsed.kind).toBe("aes128cbc");
    if (parsed.kind !== "aes128cbc") return;

    const compact = formatCompactAesCbcJson(parsed.key, parsed.iv);
    expect(compact.length).toBeLessThanOrEqual(96);

    const dec = new WebCryptoFairPlayDecryptor();

    // Pack two golden samples (9354 B each; 9354 % 16 === 10 unaligned tail)
    // separated by a 10-byte (< 16 B) clear sample to verify batch boundary
    // fixups, skipped short samples, and untouched unaligned tails.
    const tiny = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const buf = new Uint8Array(GOLDEN_CT.length * 2 + tiny.length);
    buf.set(GOLDEN_CT, 0);
    buf.set(tiny, GOLDEN_CT.length);
    buf.set(GOLDEN_CT, GOLDEN_CT.length + tiny.length);

    await dec.decryptSamplesInPlace("skd://golden/x86", GOLDEN_JSON, buf, [
      { offset: 0, size: GOLDEN_CT.length },
      { offset: GOLDEN_CT.length, size: tiny.length },
      { offset: GOLDEN_CT.length + tiny.length, size: GOLDEN_CT.length },
    ]);

    expect(Buffer.from(buf.subarray(0, GOLDEN_CT.length)).equals(GOLDEN_PT)).toBe(
      true,
    );
    expect(
      Buffer.from(
        buf.subarray(GOLDEN_CT.length, GOLDEN_CT.length + tiny.length),
      ).equals(tiny),
    ).toBe(true);
    expect(
      Buffer.from(buf.subarray(GOLDEN_CT.length + tiny.length)).equals(GOLDEN_PT),
    ).toBe(true);

    // Compact aes128cbc JSON round-trip produces identical plaintext.
    const bufCompact = new Uint8Array(GOLDEN_CT);
    await dec.decryptSamplesInPlace("skd://golden/compact", compact, bufCompact, [
      { offset: 0, size: bufCompact.length },
    ]);
    expect(Buffer.from(bufCompact).equals(GOLDEN_PT)).toBe(true);

    // Additive aesKey + aesIv fields alongside legacy fields also hit fast path.
    const compactObj = JSON.parse(compact) as { key: string; iv: string };
    const additiveJson = JSON.stringify({
      aesKey: compactObj.key,
      aesIv: compactObj.iv,
      ctx: "ignored",
      state: "ignored",
    });
    const parsedAdditive = await parseFairPlayTemplate(additiveJson);
    expect(parsedAdditive.kind).toBe("aes128cbc");

    dec.dispose();
  });

  it("handles multi-batch (> 4 MiB) decryption across fragments bit-for-bit", async () => {
    const parsed = await parseFairPlayTemplate(GOLDEN_JSON);
    expect(parsed.kind).toBe("aes128cbc");
    if (parsed.kind !== "aes128cbc") return;
    const compact = formatCompactAesCbcJson(parsed.key, parsed.iv);

    // 500 copies * 9354 B ~= 4.68 MB > 4 MiB batch threshold.
    const copies = 500;
    const buf = new Uint8Array(GOLDEN_CT.length * copies);
    const samples: { offset: number; size: number; duration: number; flags: number; cto: number }[] = [];
    for (let i = 0; i < copies; i++) {
      const off = i * GOLDEN_CT.length;
      buf.set(GOLDEN_CT, off);
      samples.push({
        offset: off,
        size: GOLDEN_CT.length,
        duration: 4096,
        flags: 0,
        cto: 0,
      });
    }

    const fragments: ParsedFragment[] = [
      {
        moofOffset: 0,
        trackId: 1,
        sampleDescriptionIndex: 1,
        samples,
        senc: null,
        chunks: [
          {
            start: 0,
            end: buf.length,
            sampleCount: copies,
            sampleDescriptionIndex: 1,
          },
        ],
      },
    ];

    let lastDone = 0;
    let lastTotal = 0;
    const dec = new WebCryptoFairPlayDecryptor();
    await decryptFairPlayInPlace(
      buf,
      fragments,
      ["skd://golden/multi"],
      async () => compact,
      dec,
      {
        onProgress(done, total) {
          lastDone = done;
          lastTotal = total;
        },
      },
    );

    expect(lastDone).toBe(lastTotal);
    expect(lastTotal).toBe(buf.length);
    for (const idx of [0, 1, 224, 225, 449, 499]) {
      const off = idx * GOLDEN_CT.length;
      expect(
        Buffer.from(buf.subarray(off, off + GOLDEN_CT.length)).equals(GOLDEN_PT),
      ).toBe(true);
    }
    dec.dispose();
  });

  it("falls back to pure-TS x86 white-box when extraction fails", async () => {
    // Corrupt one byte of the tIn linear-map table (ctx[0x4180]) so algebraic
    // extraction rejects the non-linear map and falls back cleanly.
    const obj = JSON.parse(GOLDEN_JSON) as Record<string, string>;
    const ctxBytes = Buffer.from(obj.ctx!, "base64");
    ctxBytes[0x4181] = (ctxBytes[0x4181] ?? 0) ^ 0xff;
    const brokenJson = JSON.stringify({ ...obj, ctx: ctxBytes.toString("base64") });

    const parsed = await parseFairPlayTemplate(brokenJson);
    expect(parsed.kind).toBe("x86-whitebox");
    if (parsed.kind !== "x86-whitebox") return;

    // Restoring ctx[0x4181] on the fallback template verifies our pure-TS x86
    // white-box evaluator matches the golden plaintext byte-for-byte directly.
    parsed.tmpl.ctx.b[0x4181]! ^= 0xff;
    const dv = new DataView(parsed.tmpl.ctx.b.buffer);
    parsed.tmpl.ctx.w[0x4180 >>> 2] = dv.getUint32(0x4180, true);

    const out = new Uint8Array(GOLDEN_CT);
    decryptSampleX86(parsed.tmpl, out);
    expect(Buffer.from(out).equals(GOLDEN_PT)).toBe(true);
  });

  it("rejects legacy arm64 white-box templates with an actionable error", async () => {
    await expect(
      parseFairPlayTemplate(
        JSON.stringify({ arch: "arm64", ctx: "AAAA", frame: "BBBB" }),
      ),
    ).rejects.toThrow(/format=aes128cbc/);
  });
});
