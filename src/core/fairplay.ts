/**
 * Pure-TypeScript FairPlay SAMPLE-AES-CBC decryptor backed by native WebCrypto
 * `SubtleCrypto` (AES-128-CBC), with algebraic x86_64 key extraction + 3-block
 * cryptographic self-verification + pure-TS x86 white-box fallback for legacy
 * wrappers.
 *
 * No WebAssembly, no Web Workers, and no `'wasm-unsafe-eval'` CSP required.
 */

import {
  type ParsedFairPlayTemplate,
  decryptSampleX86,
  formatCompactAesCbcJson,
  parseFairPlayTemplate,
} from "./fairplay/aes-extract.ts";
import type { ParsedFragment } from "./mp4/fragments.ts";
import type { Logger } from "./types.ts";

export {
  formatCompactAesCbcJson,
  parseFairPlayTemplate,
  type ParsedFairPlayTemplate,
};

const EMPTY_BYTES = new Uint8Array(new ArrayBuffer(0));
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const KEY_CACHE_LIMIT = 64;

export interface SampleSpan {
  offset: number;
  size: number;
}

export interface FairPlayDecryptor {
  decryptSamplesInPlace(
    keyUri: string,
    templateJson: string,
    buf: Uint8Array,
    samples: readonly SampleSpan[],
    signal?: AbortSignal,
  ): Promise<void>;
  dispose?(): void;
}

/**
 * Decrypts a batch of FairPlay samples in `buf` in place via a single batched
 * WebCrypto AES-128-CBC call:
 *
 * 1. Concatenate every sample's 16-byte-aligned prefix (`size & ~15`) into one
 *    contiguous ciphertext buffer `ct` (skipping samples shorter than 16 bytes;
 *    unaligned trailing bytes are never modified).
 * 2. Append one synthetic 16-byte PKCS#7 padding ciphertext block
 *    `AES_K(lastBlock XOR 0x10^16)` via `encrypt(iv = lastBlock, empty)` so
 *    WebCrypto's mandatory PKCS#7 unpadding strips exactly that trailing block.
 * 3. Run one `crypto.subtle.decrypt({ name: "AES-CBC", iv }, cryptoKey, ct)`
 *    call across the entire batch (exercising hardware AES-NI / ARMv8 Crypto).
 * 4. For every sample after the first, fix its first 16-byte block by XORing
 *    with `prevSampleLastCipherBlock XOR iv` (removing cross-sample CBC
 *    chaining while keeping all inner blocks untouched), then write back into
 *    `buf`.
 */
export async function decryptSamplesAesCbcInPlace(
  parsed: Extract<ParsedFairPlayTemplate, { kind: "aes128cbc" }>,
  buf: Uint8Array,
  samples: readonly SampleSpan[],
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  let totalHead = 0;
  for (let i = 0; i < samples.length; i++) {
    totalHead += samples[i]!.size & ~15;
  }
  if (totalHead === 0) return;

  const ct = new Uint8Array(new ArrayBuffer(totalHead + 16));
  let packedOff = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const head = s.size & ~15;
    if (head === 0) continue;
    ct.set(buf.subarray(s.offset, s.offset + head), packedOff);
    packedOff += head;
  }

  const lastBlock = ct.subarray(totalHead - 16, totalHead);
  const padBlock = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-CBC", iv: lastBlock },
      parsed.cryptoKey,
      EMPTY_BYTES,
    ),
  );
  ct.set(padBlock, totalHead);

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const pt = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-CBC", iv: parsed.iv },
      parsed.cryptoKey,
      ct,
    ),
  );
  if (pt.byteLength !== totalHead) {
    throw new Error(
      `fairplay WebCrypto decrypt length mismatch: got ${pt.byteLength}, want ${totalHead}`,
    );
  }

  const iv = parsed.iv;
  packedOff = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const head = s.size & ~15;
    if (head === 0) continue;
    if (packedOff > 0) {
      const prevOff = packedOff - 16;
      for (let k = 0; k < 16; k++) {
        pt[packedOff + k] =
          pt[packedOff + k]! ^ ct[prevOff + k]! ^ iv[k]!;
      }
    }
    buf.set(pt.subarray(packedOff, packedOff + head), s.offset);
    packedOff += head;
  }
}

/**
 * Default FairPlay decryptor powered by WebCrypto `SubtleCrypto` AES-128-CBC.
 * Caches parsed/imported keys by `(keyUri, templateJson)` in a bounded LRU so
 * key rotation (`keyEpoch` change) can never serve a stale `CryptoKey`.
 */
export class WebCryptoFairPlayDecryptor implements FairPlayDecryptor {
  private readonly keyCache = new Map<
    string,
    Promise<ParsedFairPlayTemplate>
  >();

  async getParsedKey(
    keyUri: string,
    templateJson: string,
  ): Promise<ParsedFairPlayTemplate> {
    const cacheKey = `${keyUri}\0${templateJson}`;
    const hit = this.keyCache.get(cacheKey);
    if (hit) {
      this.keyCache.delete(cacheKey);
      this.keyCache.set(cacheKey, hit);
      return hit;
    }

    const pending = parseFairPlayTemplate(templateJson).catch((err) => {
      if (this.keyCache.get(cacheKey) === pending) {
        this.keyCache.delete(cacheKey);
      }
      throw err;
    });
    this.keyCache.set(cacheKey, pending);
    while (this.keyCache.size > KEY_CACHE_LIMIT) {
      const oldest = this.keyCache.keys().next().value;
      if (oldest !== undefined) this.keyCache.delete(oldest);
      else break;
    }
    return pending;
  }

  async decryptSamplesInPlace(
    keyUri: string,
    templateJson: string,
    buf: Uint8Array,
    samples: readonly SampleSpan[],
    signal?: AbortSignal,
  ): Promise<void> {
    if (samples.length === 0) return;
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const parsed = await this.getParsedKey(keyUri, templateJson);
    if (parsed.kind === "aes128cbc") {
      await decryptSamplesAesCbcInPlace(parsed, buf, samples, signal);
      return;
    }
    // Pure-TS x86 white-box fallback (only hit if 3-block self-verification failed).
    for (let i = 0; i < samples.length; i++) {
      if ((i & 63) === 0 && signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const s = samples[i]!;
      const head = s.size & ~15;
      if (head === 0) continue;
      decryptSampleX86(parsed.tmpl, buf.subarray(s.offset, s.offset + head));
    }
  }

  dispose(): void {
    this.keyCache.clear();
  }
}

interface BatchPlan {
  keyUri: string;
  samples: SampleSpan[];
  totalBytes: number;
}

/**
 * Decrypts all FairPlay-encrypted fragments in `buf` in place.
 * Groups consecutive same-key fragments into bounded batches (up to 4 MiB) and
 * dispatches them to `decryptor` (defaulting to WebCrypto AES-128-CBC).
 */
export async function decryptFairPlayInPlace(
  buf: Uint8Array,
  fragments: readonly ParsedFragment[],
  keys: readonly string[],
  getTemplateJson: (keyUri: string) => Promise<string>,
  decryptor: FairPlayDecryptor = new WebCryptoFairPlayDecryptor(),
  opts: {
    signal?: AbortSignal;
    logger?: Logger;
    onProgress?: (doneBytes: number, totalBytes: number) => void;
  } = {},
): Promise<{ notes: string[] }> {
  if (fragments.length === 0) {
    throw new Error("no fragments extracted from media");
  }
  if (keys.length === 0) {
    throw new Error("fairplay decrypt: no keys available");
  }

  const notes: string[] = [];
  let keyFallbacks = 0;
  let unkeyedDesc = 0;

  const batches: BatchPlan[] = [];
  let current: BatchPlan | null = null;
  let totalSampleBytes = 0;

  for (const frag of fragments) {
    const descIndex = frag.sampleDescriptionIndex;
    let keyIndex = Math.max(0, descIndex - 1);
    if (keyIndex >= keys.length) {
      keyIndex = 0;
      keyFallbacks++;
      unkeyedDesc = descIndex;
    }
    const keyUri = keys[keyIndex]!;

    for (const s of frag.samples) {
      totalSampleBytes += s.size;
      const head = s.size & ~15;
      if (head === 0) continue;
      if (
        !current ||
        current.keyUri !== keyUri ||
        (current.totalBytes > 0 && current.totalBytes + head > MAX_BATCH_BYTES)
      ) {
        current = {
          keyUri,
          samples: [s],
          totalBytes: head,
        };
        batches.push(current);
      } else {
        current.samples.push(s);
        current.totalBytes += head;
      }
    }
  }

  if (keyFallbacks > 0) {
    const msg = `${keyFallbacks}/${fragments.length} fragments referenced unkeyed sample description ${unkeyedDesc}; fell back to keys[0]`;
    opts.logger?.warn(msg);
    notes.push(msg);
  }

  // Resolve all needed templates in parallel before decrypting.
  const neededKeys = Array.from(new Set(batches.map((b) => b.keyUri)));
  const templateByKey = new Map<string, string>();
  await Promise.all(
    neededKeys.map(async (k) => {
      templateByKey.set(k, await getTemplateJson(k));
    }),
  );

  let doneBytes = 0;
  let lastProgressAt = 0;
  for (const batch of batches) {
    if (opts.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const templateJson = templateByKey.get(batch.keyUri)!;
    await decryptor.decryptSamplesInPlace(
      batch.keyUri,
      templateJson,
      buf,
      batch.samples,
      opts.signal,
    );
    doneBytes += batch.totalBytes;
    if (opts.onProgress) {
      const now = Date.now();
      if (now - lastProgressAt >= 100 || doneBytes >= totalSampleBytes) {
        lastProgressAt = now;
        opts.onProgress(Math.min(doneBytes, totalSampleBytes), totalSampleBytes);
      }
    }
  }

  if (opts.onProgress && doneBytes < totalSampleBytes) {
    opts.onProgress(totalSampleBytes, totalSampleBytes);
  }

  return { notes };
}
