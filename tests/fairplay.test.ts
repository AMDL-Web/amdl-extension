import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  WebCryptoFairPlayDecryptor,
  decryptFairPlayInPlace,
  importFairPlayKey,
} from "../src/core/fairplay.ts";
import type { ParsedFragment } from "../src/core/mp4/fragments.ts";

const GOLDEN_KEY = Uint8Array.from(
  Buffer.from("17cf7782f909c3c6d548f86913f571d3", "hex"),
);
const GOLDEN_IV = Uint8Array.from(
  Buffer.from("71d720fa09de4494726493168c7dc392", "hex"),
);
const GOLDEN_CT = new Uint8Array(
  readFileSync(path.resolve("tests/fixtures/fairplay/track_1720704575_s1.ct")),
);
const GOLDEN_PT = new Uint8Array(
  readFileSync(path.resolve("tests/fixtures/fairplay/track_1720704575_s1.pt")),
);

describe("FairPlay WebCrypto AES-128-CBC", () => {
  it("decrypts golden FairPlay samples with batch fixups, short samples, and unaligned tails", async () => {
    const dec = new WebCryptoFairPlayDecryptor();

    // Pack two golden samples (9354 B each; 9354 % 16 === 10 unaligned tail)
    // separated by a 10-byte (< 16 B) clear sample to verify batch boundary
    // fixups, skipped short samples, and untouched unaligned tails.
    const tiny = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const buf = new Uint8Array(GOLDEN_CT.length * 2 + tiny.length);
    buf.set(GOLDEN_CT, 0);
    buf.set(tiny, GOLDEN_CT.length);
    buf.set(GOLDEN_CT, GOLDEN_CT.length + tiny.length);

    await dec.decryptSamplesInPlace(
      "skd://golden/native",
      { key: GOLDEN_KEY, iv: GOLDEN_IV },
      buf,
      [
        { offset: 0, size: GOLDEN_CT.length },
        { offset: GOLDEN_CT.length, size: tiny.length },
        { offset: GOLDEN_CT.length + tiny.length, size: GOLDEN_CT.length },
      ],
    );

    expect(
      Buffer.from(buf.subarray(0, GOLDEN_CT.length)).equals(GOLDEN_PT),
    ).toBe(true);
    expect(
      Buffer.from(
        buf.subarray(GOLDEN_CT.length, GOLDEN_CT.length + tiny.length),
      ).equals(tiny),
    ).toBe(true);
    expect(
      Buffer.from(buf.subarray(GOLDEN_CT.length + tiny.length)).equals(
        GOLDEN_PT,
      ),
    ).toBe(true);

    dec.dispose();
  });

  it("handles multi-batch (> 4 MiB) decryption across fragments bit-for-bit", async () => {
    // 500 copies * 9354 B ~= 4.68 MB > 4 MiB batch threshold.
    const copies = 500;
    const buf = new Uint8Array(GOLDEN_CT.length * copies);
    const samples: {
      offset: number;
      size: number;
      duration: number;
      flags: number;
      cto: number;
    }[] = [];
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
      async () => ({ key: GOLDEN_KEY, iv: GOLDEN_IV }),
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
        Buffer.from(buf.subarray(off, off + GOLDEN_CT.length)).equals(
          GOLDEN_PT,
        ),
      ).toBe(true);
    }
    dec.dispose();
  });

  it("rejects non-16-byte key or IV inputs", async () => {
    await expect(
      importFairPlayKey({ key: new Uint8Array(8), iv: GOLDEN_IV }),
    ).rejects.toThrow(/key is 8 bytes/);
    await expect(
      importFairPlayKey({ key: GOLDEN_KEY, iv: new Uint8Array(12) }),
    ).rejects.toThrow(/iv is 12 bytes/);
  });
});
