/**
 * Pure-TypeScript FairPlay SAMPLE-AES-CBC decryptor backed by native WebCrypto
 * `SubtleCrypto` (AES-128-CBC).
 *
 * Accepts raw 16-byte AES-128 key + 16-byte IV pairs unwrapped directly by
 * `amcore-hiro-ts` (FairPlay SPC/CKC). No WebAssembly, no Web Workers, and no
 * `'wasm-unsafe-eval'` CSP required.
 */

import type { ParsedFragment } from "./mp4/fragments.ts";
import type { Logger } from "./types.ts";

const EMPTY_BYTES = new Uint8Array(new ArrayBuffer(0));
const MAX_BATCH_BYTES = 4 * 1024 * 1024;
const KEY_CACHE_LIMIT = 64;

export interface SampleSpan {
  offset: number;
  size: number;
}

export interface FairPlayKeyMaterial {
  key: Uint8Array;
  iv: Uint8Array;
}

export interface ImportedFairPlayKey {
  key: Uint8Array<ArrayBuffer>;
  iv: Uint8Array<ArrayBuffer>;
  cryptoKey: CryptoKey;
}

export interface FairPlayDecryptor {
  decryptSamplesInPlace(
    keyUri: string,
    material: FairPlayKeyMaterial,
    buf: Uint8Array,
    samples: readonly SampleSpan[],
    signal?: AbortSignal,
  ): Promise<void>;
  dispose?(): void;
}

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

function copyToArrayBuffer(src: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(src.byteLength));
  out.set(src);
  return out;
}

export async function importFairPlayKey(
  material: FairPlayKeyMaterial,
): Promise<ImportedFairPlayKey> {
  if (material.key.byteLength !== 16) {
    throw new Error(
      `fairplay AES-128-CBC key is ${material.key.byteLength} bytes, want 16`,
    );
  }
  if (material.iv.byteLength !== 16) {
    throw new Error(
      `fairplay AES-128-CBC iv is ${material.iv.byteLength} bytes, want 16`,
    );
  }
  const key = copyToArrayBuffer(material.key);
  const iv = copyToArrayBuffer(material.iv);
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "AES-CBC" },
    false,
    ["encrypt", "decrypt"],
  );
  return { key, iv, cryptoKey };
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
  imported: ImportedFairPlayKey,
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
      imported.cryptoKey,
      EMPTY_BYTES,
    ),
  );
  ct.set(padBlock, totalHead);

  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }

  const pt = new Uint8Array(
    await crypto.subtle.decrypt(
      { name: "AES-CBC", iv: imported.iv },
      imported.cryptoKey,
      ct,
    ),
  );
  if (pt.byteLength !== totalHead) {
    throw new Error(
      `fairplay WebCrypto decrypt length mismatch: got ${pt.byteLength}, want ${totalHead}`,
    );
  }

  const iv = imported.iv;
  packedOff = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i]!;
    const head = s.size & ~15;
    if (head === 0) continue;
    if (packedOff > 0) {
      const prevOff = packedOff - 16;
      for (let k = 0; k < 16; k++) {
        pt[packedOff + k] = pt[packedOff + k]! ^ ct[prevOff + k]! ^ iv[k]!;
      }
    }
    buf.set(pt.subarray(packedOff, packedOff + head), s.offset);
    packedOff += head;
  }
}

/**
 * Default FairPlay decryptor powered by WebCrypto `SubtleCrypto` AES-128-CBC.
 * Caches imported keys by `(keyUri, keyHex, ivHex)` in a bounded LRU.
 */
export class WebCryptoFairPlayDecryptor implements FairPlayDecryptor {
  private readonly keyCache = new Map<string, Promise<ImportedFairPlayKey>>();

  async getImportedKey(
    keyUri: string,
    material: FairPlayKeyMaterial,
  ): Promise<ImportedFairPlayKey> {
    const cacheKey = `${keyUri}\0${toHex(material.key)}\0${toHex(material.iv)}`;
    const hit = this.keyCache.get(cacheKey);
    if (hit) {
      this.keyCache.delete(cacheKey);
      this.keyCache.set(cacheKey, hit);
      return hit;
    }

    const pending = importFairPlayKey(material).catch((err) => {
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
    material: FairPlayKeyMaterial,
    buf: Uint8Array,
    samples: readonly SampleSpan[],
    signal?: AbortSignal,
  ): Promise<void> {
    if (samples.length === 0) return;
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const imported = await this.getImportedKey(keyUri, material);
    await decryptSamplesAesCbcInPlace(imported, buf, samples, signal);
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
  getKeyMaterial: (keyUri: string) => Promise<FairPlayKeyMaterial>,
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

  // Resolve all needed keys in parallel before decrypting.
  const neededKeys = Array.from(new Set(batches.map((b) => b.keyUri)));
  const materialByKey = new Map<string, FairPlayKeyMaterial>();
  await Promise.all(
    neededKeys.map(async (k) => {
      materialByKey.set(k, await getKeyMaterial(k));
    }),
  );

  let doneBytes = 0;
  let lastProgressAt = 0;
  for (const batch of batches) {
    if (opts.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const material = materialByKey.get(batch.keyUri)!;
    await decryptor.decryptSamplesInPlace(
      batch.keyUri,
      material,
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
