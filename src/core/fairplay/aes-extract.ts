/**
 * FairPlay key template parsing, compact `aes128cbc` decoding, algebraic x86_64
 * white-box AES-128-CBC key/IV extraction, cryptographic 3-block
 * self-verification, and pure-TS x86 white-box fallback.
 *
 * Ported from `AMDL-Web/amcore-go/fairplay` (template.go, aes_schedule.go,
 * aes_extract.go, decrypt.go).
 */

import {
  type CtxTable,
  type Round1Regs,
  ST_SIZE,
  ctxb,
  round1_mid,
  round1_tail,
  round2_sub6400,
  round3_sub8000,
  t4,
} from "./x86-rounds.ts";

const CTX_SIZE = 0x8000;
const STATE_SIZE = 0x2000;

const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]);

const AES_INV_SBOX = new Uint8Array([
  0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
  0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
  0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
  0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
  0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
  0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
  0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
  0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
  0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
  0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
  0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
  0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
  0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
  0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
  0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
  0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
]);

const AES_RCON = new Uint8Array([
  0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36,
]);

const ST_SLOTS = [
  0x30, 0x40, 0x48, 0x50, 0x58, 0x5a, 0x60, 0x68, 0x70, 0x72, 0x78, 0x80, 0x88, 0x90, 0x96,
  0x98, 0xa0, 0xb0, 0xc0, 0xc8, 0xd0, 0xd8, 0xe0, 0xe8, 0xf0, 0xf8, 0x100, 0x104, 0x108,
  0x112, 0x118, 0x120, 0x130, 0x144, 0x150, 0x152, 0x158, 0x160, 0x168, 0x170, 0x178,
  0x180, 0x188, 0x190, 0x192, 0x198, 0x1a0, 0x1a8, 0x1b0, 0x1b8, 0x1c0, 0x200, 0x208,
  0x210, 0x216, 0x218, 0x220, 0x224, 0x228, 0x230, 0x232, 0x238, 0x240, 0x248, 0x250,
  0x256, 0x258, 0x260, 0x264, 0x268, 0x270, 0x280, 0x288, 0x290, 0x298, 0x2a0, 0x2a8,
  0x2b0, 0x2b8, 0x2c0, 0x2c8, 0x2d0, 0x2d8, 0x2e0, 0x2e8, 0x2f0, 0x2f8, 0x300, 0x304,
  0x308, 0x310, 0x318, 0x320, 0x328, 0x330, 0x336, 0x338, 0x340, 0x344, 0x348, 0x350,
  0x352, 0x358, 0x360, 0x368, 0x370, 0x376, 0x378, 0x380, 0x384, 0x388, 0x390, 0x392,
  0x398, 0x3b0, 0x3b8, 0x3c0, 0x3c8, 0x3d0, 0x3e0, 0x3e8, 0x3f8, 0x400, 0x408, 0x410,
  0x416, 0x418, 0x420, 0x424, 0x428, 0x430, 0x432, 0x440, 0x448, 0x450, 0x460, 0x468,
  0x470, 0x478, 0x480, 0x488, 0x490, 0x4d8, 0x4e0, 0x4e8, 0x4f0, 0x4f8, 0x500, 0x508,
  0x510, 0x512, 0x518, 0x520, 0x528, 0x530, 0x536, 0x538, 0x540, 0x548, 0x550, 0x552,
  0x558, 0x560, 0x568, 0x570, 0x576, 0x578, 0x580, 0x584, 0x588, 0x590, 0x592, 0x598,
  0x5a0, 0x5a8, 0x5b0, 0x5b8, 0x5c0, 0x5c8, 0x5d8, 0x5e8, 0x5f0, 0x5f8, 0x600, 0x608,
  0x610, 0x616, 0x618, 0x620, 0x624, 0x628, 0x638, 0x640, 0x648, 0x656, 0x658, 0x660,
  0x664, 0x668, 0x670, 0x672, 0x678, 0x680, 0x688, 0x690, 0x696, 0x698, 0x6a8, 0x6b0,
  0x6b8, 0x6c0, 0x6c8, 0x6d8, 0x6e0, 0x6e8, 0x6f0, 0x6f8, 0x700, 0x708, 0x720, 0x728,
  0x736, 0x740, 0x752, 0x760, 0x768, 0x770, 0x778, 0x780, 0x792, 0x816, 0x824, 0x872,
  0x912, 0x944, 0x952, 0x960, 0x992, 0x1040, 0x1088, 0x1328, 0x1360, 0x1368, 0x1384,
  0x1408, 0x1416, 0x1424, 0x1432, 0x1440, 0x1448, 0x1456, 0x1480, 0x1512, 0x1528,
  0x1536, 0x1552, 0x1560, 0x1568, 0x1576, 0x1632, 0x1704, 0x1720, 0x1760,
];

const X86_IV_SLOTS = [
  376, 400, 280, 992,
  352, 392, 224, 288,
  256, 208, 248, 264,
  240, 232, 1040, 192,
];

/**
 * Deterministic 3-block (48-byte) non-trivial ciphertext used to
 * cryptographically self-verify that an extracted (key, iv) pair reproduces
 * the white-box output bit-for-bit across block 0 (IV) and blocks 1-2 (CBC
 * chaining, 384 bits total).
 */
const VERIFY_INPUT = new Uint8Array([
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17,
  0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f,
  0x20, 0x31, 0x42, 0x53, 0x64, 0x75, 0x86, 0x97,
  0xa8, 0xb9, 0xca, 0xdb, 0xec, 0xfd, 0x0e, 0x1f,
]);

const EMPTY_BYTES = new Uint8Array(new ArrayBuffer(0));

export interface R1Entry {
  rdx: number;
  rcx: number;
  rax: number;
  r9: number;
  rbp: number;
}

export interface X86WhiteBoxTemplate {
  ctx: CtxTable;
  stInit: Uint32Array;
  r1: R1Entry;
}

export type ParsedFairPlayTemplate =
  | {
      kind: "aes128cbc";
      key: Uint8Array<ArrayBuffer>;
      iv: Uint8Array<ArrayBuffer>;
      cryptoKey: CryptoKey;
    }
  | {
      kind: "x86-whitebox";
      tmpl: X86WhiteBoxTemplate;
    };

function decodeBase64Flexible(input: string): Uint8Array<ArrayBuffer> {
  const clean = input.trim().replace(/\s+/g, "");
  const padded =
    clean.length % 4 === 0 ? clean : clean + "=".repeat(4 - (clean.length % 4));
  const bin = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function encodeBase64Raw(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/=+$/, "");
}

export function formatCompactAesCbcJson(
  key: Uint8Array,
  iv: Uint8Array,
): string {
  return `{"arch":"aes128cbc","key":"${encodeBase64Raw(key)}","iv":"${encodeBase64Raw(iv)}"}`;
}

function parseRegisterLow32(raw: string): number {
  const trimmed = raw.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]+$/.test(trimmed)) {
    throw new Error(`invalid hex register "${raw}"`);
  }
  return Number(BigInt(`0x${trimmed}`) & 0xffffffffn) >>> 0;
}

function gfMul(a: number, b: number): number {
  let r = 0;
  let aa = a & 0xff;
  let bb = b & 0xff;
  for (let i = 0; i < 8; i++) {
    if (bb & 1) r ^= aa;
    aa = aa & 0x80 ? ((aa << 1) ^ 0x1b) & 0xff : (aa << 1) & 0xff;
    bb >>>= 1;
  }
  return r;
}

function invertAes128KeySchedule(k10: Uint8Array): Uint8Array<ArrayBuffer> {
  let rk = new Uint8Array(new ArrayBuffer(16));
  rk.set(k10);
  for (let r = 9; r >= 0; r--) {
    const prev = new Uint8Array(new ArrayBuffer(16));
    for (let i = 0; i < 4; i++) {
      prev[12 + i] = rk[12 + i]! ^ rk[8 + i]!;
      prev[8 + i] = rk[8 + i]! ^ rk[4 + i]!;
      prev[4 + i] = rk[4 + i]! ^ rk[i]!;
    }
    prev[0] = rk[0]! ^ AES_SBOX[prev[13]!]! ^ AES_RCON[r]!;
    prev[1] = rk[1]! ^ AES_SBOX[prev[14]!]!;
    prev[2] = rk[2]! ^ AES_SBOX[prev[15]!]!;
    prev[3] = rk[3]! ^ AES_SBOX[prev[12]!]!;
    rk = prev;
  }
  return rk;
}

function isGf2Linear(tbl: Uint8Array): boolean {
  if (tbl[0] !== 0) return false;
  for (let i = 1; i < 256; i++) {
    const lb = i & -i;
    if (tbl[i] !== (tbl[i ^ lb]! ^ tbl[lb]!)) {
      return false;
    }
  }
  return true;
}

function buildLinearMaps(
  tIn: Uint8Array,
  tOut: Uint8Array,
): { L: Uint8Array; Linv: Uint8Array } | null {
  if (tIn.byteLength < 256 || tOut.byteLength < 256) return null;
  const L = new Uint8Array(256);
  const Linv = new Uint8Array(256);
  const cIn = tIn[0]!;
  const cOut = tOut[0]!;
  for (let i = 0; i < 256; i++) {
    L[i] = tIn[i]! ^ cIn;
    Linv[i] = tOut[i]! ^ cOut;
  }
  if (!isGf2Linear(L)) return null;
  for (let i = 0; i < 256; i++) {
    if (Linv[L[i]!] !== i) return null;
  }
  return { L, Linv };
}

function findTdCin(
  words: Uint32Array,
  L: Uint8Array,
  Linv: Uint8Array,
): number | null {
  if (words.length < 256) return null;
  const target = new Uint8Array(256);
  for (let x = 0; x < 256; x++) {
    target[x] = gfMul(AES_INV_SBOX[x]!, 0x0e);
  }
  const check = (cin: number): boolean => {
    for (let shift = 0; shift < 32; shift += 8) {
      const c0 = Linv[(words[L[0]! ^ cin]! >>> shift) & 0xff]! ^ target[0]!;
      let match = true;
      for (let x = 1; x < 256; x++) {
        if ((Linv[(words[L[x]! ^ cin]! >>> shift) & 0xff]! ^ target[x]!) !== c0) {
          match = false;
          break;
        }
      }
      if (match) return true;
    }
    return false;
  };
  if (check(0xe5)) return 0xe5;
  for (let c = 0; c < 256; c++) {
    if (c === 0xe5) continue;
    if (check(c)) return c;
  }
  return null;
}

function reconstructBlock(pt: [number, number][], out: Uint8Array, offset: number): void {
  let base = pt[0]![0];
  for (let i = 1; i < pt.length; i++) {
    const v = pt[i]![0];
    if (v < base) base = v;
  }
  out.fill(0, offset, offset + 16);
  for (let i = 0; i < pt.length; i++) {
    const idx = (pt[i]![0] - base) >>> 0;
    if (idx < 16) {
      out[offset + idx] = pt[i]![1] & 0xff;
    }
  }
}

function decryptBlockX86(
  ctx: CtxTable,
  st: Uint32Array,
  regs: Round1Regs,
  ct: Uint8Array,
  bi: number,
): void {
  const mid = round1_mid(ctx, st, ct, regs);
  const r2 = round1_tail(
    ctx,
    st,
    mid.rax,
    mid.r13 & 0xff,
    mid.r15 & 0xff,
    mid.r8 & 0xff,
    mid.r14 & 0xff,
  );
  const r2v = round2_sub6400(
    ctx,
    st,
    r2.rdi,
    r2.rsi,
    r2.rdx,
    r2.rcx,
    r2.r8,
    r2.r9,
    r2.rax,
    r2.rbx,
    r2.r10,
    r2.r11,
    r2.r13,
    r2.r14,
    r2.r15,
    0,
  );

  const cp12 = r2v.cp12;
  const r8p = (cp12[2] ^ st[0x5b8]! ^ cp12[1]) >>> 0;
  const v6 =
    (t4(ctx, 0x46a0, (st[0x390]! ^ 0x2b) >>> 0) ^
      st[0x5f0]! ^
      t4(ctx, 0x4ac0, (((r8p >>> 24) & 0xff) ^ 0x29) >>> 0) ^
      t4(ctx, 0x2ff0, (((st[0x298]! >>> 16) & 0xff) ^ 0xd6) >>> 0)) >>>
    0;
  const v9 =
    (t4(ctx, 0x4ac0, cp12[0]) ^
      st[0x540]! ^
      t4(ctx, 0x2ff0, (((r2v.v171 >>> 16) & 0xff) ^ 0x69) >>> 0)) >>>
    0;
  const v11 =
    (t4(ctx, 0x3950, ((st[0x298]! & 0xff) ^ 0x57) >>> 0) ^
      st[0x538]! ^
      t4(ctx, 0x46a0, (((r8p >>> 8) & 0xff) ^ 0x2f) >>> 0)) >>>
    0;

  const r3v = round3_sub8000(
    ctx,
    st,
    st[0x270]!,
    r2v.v189,
    r8p & 0xff,
    (r8p >>> 16) & 0xffff,
    st[0x280]!,
    v6,
    (r8p >>> 16) & 0xff,
    v9,
    r2v.v187 & 0xff,
    v11,
    r2v.v189,
  );

  reconstructBlock(r3v.pt, ct, bi * 16);
  st[0x108] = st[0x180]!;
  st[0x220] = (st[0x220]! + 0x10) >>> 0;
}

/**
 * Pure-TS x86_64 white-box sample decryption (in place, 16-byte-aligned prefix).
 * Used for 3-block self-verification and as a transparent fallback if a
 * non-standard x86 template ever fails algebraic AES-128-CBC extraction.
 */
export function decryptSampleX86(
  tmpl: X86WhiteBoxTemplate,
  sample: Uint8Array,
): void {
  const n = Math.floor(sample.byteLength / 16);
  if (n === 0) return;
  const st = new Uint32Array(tmpl.stInit);
  const regs: Round1Regs = {
    rdi: 0,
    rsi: 0,
    rdx: tmpl.r1.rdx,
    rcx: tmpl.r1.rcx,
    r8: 0,
    r9: tmpl.r1.r9,
    rax: tmpl.r1.rax,
    rbx: 0,
    r10: 0,
    r11: 0,
    r12: 0,
    r13: 0,
    r14: 0,
    r15: 0,
    rbp: tmpl.r1.rbp,
  };
  for (let bi = 0; bi < n; bi++) {
    regs.rdi = (0x1eb2c6b4 ^ ((bi << 4) >>> 0)) >>> 0;
    regs.rsi = (0x8 + ((bi << 4) >>> 0)) >>> 0;
    decryptBlockX86(tmpl.ctx, st, regs, sample, bi);
  }
}

/**
 * Decrypts a single 16-byte-multiple unpadded ciphertext using WebCrypto
 * AES-128-CBC by appending a synthetic 16-byte PKCS#7 padding block
 * `AES_K(lastBlock XOR 0x10^16)` computed via `encrypt(iv=lastBlock, empty)`.
 */
export async function decryptUnpaddedAesCbc(
  cryptoKey: CryptoKey,
  iv: Uint8Array<ArrayBuffer>,
  ciphertext: Uint8Array,
): Promise<Uint8Array> {
  const len = ciphertext.byteLength;
  if (len === 0) return new Uint8Array(0);
  if ((len & 15) !== 0) {
    throw new Error(`AES-CBC unpadded length ${len} is not a multiple of 16`);
  }
  const padded = new Uint8Array(new ArrayBuffer(len + 16));
  padded.set(ciphertext, 0);
  const lastBlock = padded.subarray(len - 16, len);
  const padBlock = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-CBC", iv: lastBlock },
      cryptoKey,
      EMPTY_BYTES,
    ),
  );
  padded.set(padBlock, len);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv },
    cryptoKey,
    padded,
  );
  return new Uint8Array(pt);
}

async function importAesCbcKey(
  keyBytes: Uint8Array<ArrayBuffer>,
  ivBytes: Uint8Array<ArrayBuffer>,
): Promise<Extract<ParsedFairPlayTemplate, { kind: "aes128cbc" }>> {
  if (keyBytes.byteLength !== 16) {
    throw new Error(
      `fairplay aes128cbc key is ${keyBytes.byteLength} bytes, want 16`,
    );
  }
  if (ivBytes.byteLength !== 16) {
    throw new Error(
      `fairplay aes128cbc iv is ${ivBytes.byteLength} bytes, want 16`,
    );
  }
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "AES-CBC" },
    false,
    ["encrypt", "decrypt"],
  );
  return { kind: "aes128cbc", key: keyBytes, iv: ivBytes, cryptoKey };
}

async function extractX86AesKey(
  tmpl: X86WhiteBoxTemplate,
): Promise<Extract<ParsedFairPlayTemplate, { kind: "aes128cbc" }> | null> {
  const { ctx, stInit, r1 } = tmpl;
  const maps = buildLinearMaps(
    ctx.b.subarray(0x4180, 0x4280),
    ctx.b.subarray(0x5300, 0x5400),
  );
  if (!maps) return null;
  const { L, Linv } = maps;

  const tdStart = 19136 >>> 2;
  const cin = findTdCin(ctx.w.subarray(tdStart, tdStart + 256), L, Linv);
  if (cin === null) return null;

  const zeroCt = new Uint8Array(16);
  const st = new Uint32Array(stInit);
  const regs: Round1Regs = {
    rdi: 0x1eb2c6b4,
    rsi: 0x8,
    rdx: r1.rdx,
    rcx: r1.rcx,
    r8: 0,
    r9: r1.r9,
    rax: r1.rax,
    rbx: 0,
    r10: 0,
    r11: 0,
    r12: 0,
    r13: 0,
    r14: 0,
    r15: 0,
    rbp: r1.rbp,
  };
  const mid = round1_mid(ctx, st, zeroCt, regs);
  const r2 = round1_tail(
    ctx,
    st,
    mid.rax,
    mid.r13 & 0xff,
    mid.r15 & 0xff,
    mid.r8 & 0xff,
    mid.r14 & 0xff,
  );

  const r8_2 = ctxb(ctx, 0x2ee0 + (stInit[1288]! & 0xff));
  const idx = new Uint8Array([
    r2.rax & 0xff,
    ((r2.rdx >>> 16) ^ 191) & 0xff,
    (r2.rsi ^ 93) & 0xff,
    ((r2.r8 ^ r2.r10) ^ 77) & 0xff,
    ((r2.r9 >>> 24) ^ 38) & 0xff,
    ((r2.r13 >>> 16) ^ 197) & 0xff,
    (r2.r15 ^ 225) & 0xff,
    ((r8_2 ^ st[96]!) ^ 77) & 0xff,
    ((st[536]! >>> 24) ^ 115) & 0xff,
    ((st[80]! >>> 16) ^ 209) & 0xff,
    (st[600]! ^ 37) & 0xff,
    ((st[144]! ^ st[72]!) ^ 77) & 0xff,
    ((r2.r11 >>> 24) ^ 50) & 0xff,
    r2.r12 & 0xff,
    (st[616]! ^ 68) & 0xff,
    ((st[592]! ^ r2.r14) ^ 77) & 0xff,
  ]);

  const k10 = new Uint8Array(16);
  for (let i = 0; i < 16; i++) {
    k10[i] = Linv[idx[i]! ^ cin]!;
  }
  const key = invertAes128KeySchedule(k10);

  const iv = new Uint8Array(new ArrayBuffer(16));
  for (let i = 0; i < 16; i++) {
    iv[i] = Linv[stInit[X86_IV_SLOTS[i]!]! & 0xff]!;
  }

  const parsed = await importAesCbcKey(key, iv);

  // Cryptographic 3-block (48-byte) self-verification against the white-box.
  const want = new Uint8Array(VERIFY_INPUT);
  decryptSampleX86(tmpl, want);
  const got = await decryptUnpaddedAesCbc(parsed.cryptoKey, parsed.iv, VERIFY_INPUT);
  if (got.byteLength !== want.byteLength) return null;
  for (let i = 0; i < want.byteLength; i++) {
    if (got[i] !== want[i]) return null;
  }
  return parsed;
}

interface RawKeyTemplate {
  arch?: string;
  key?: string;
  iv?: string;
  aesKey?: string;
  aesIv?: string;
  ctx?: string;
  state?: string;
  rcx?: string;
  rax?: string;
  rdx?: string;
  r9?: string;
  rbp?: string;
}

/**
 * Parses a wrapper `/key` response JSON into a hardware-accelerated WebCrypto
 * AES-128-CBC key (fast path) or, if a legacy x86 white-box template fails
 * 3-block self-verification, a pure-TS x86 white-box fallback.
 *
 * Supported formats:
 * - Compact `{"arch":"aes128cbc","key":"...","iv":"..."}` (~85 B from native-lite)
 * - Additive `aesKey` + `aesIv` alongside legacy fields
 * - Legacy x86_64 white-box templates (`ctx`, `state`, `rcx`, `rax`, `rdx`, `r9`, `rbp`)
 */
export async function parseFairPlayTemplate(
  templateJson: string,
): Promise<ParsedFairPlayTemplate> {
  let raw: RawKeyTemplate;
  try {
    raw = JSON.parse(templateJson) as RawKeyTemplate;
  } catch (err) {
    throw new Error(
      `parse key template JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!raw || typeof raw !== "object") {
    throw new Error("parse key template: expected JSON object");
  }

  if (raw.arch === "aes128cbc") {
    if (typeof raw.key !== "string" || typeof raw.iv !== "string") {
      throw new Error("aes128cbc template requires key and iv fields");
    }
    return importAesCbcKey(
      decodeBase64Flexible(raw.key),
      decodeBase64Flexible(raw.iv),
    );
  }

  if (typeof raw.aesKey === "string" && typeof raw.aesIv === "string") {
    try {
      return await importAesCbcKey(
        decodeBase64Flexible(raw.aesKey),
        decodeBase64Flexible(raw.aesIv),
      );
    } catch {
      // Fall through to full template parsing if additive fields are malformed.
    }
  }

  if (raw.arch === "arm64") {
    throw new Error(
      'wrapper returned a legacy macOS arm64 white-box template without aes128cbc; upgrade native-lite to a release supporting /key?format=aes128cbc',
    );
  }

  if (typeof raw.ctx !== "string") {
    throw new Error("key template has no ctx field");
  }
  if (typeof raw.state !== "string") {
    throw new Error("key template has no state field");
  }

  const ctxBytes = decodeBase64Flexible(raw.ctx);
  if (ctxBytes.byteLength < CTX_SIZE) {
    throw new Error(
      `key template ctx is ${ctxBytes.byteLength} bytes, want at least ${CTX_SIZE}`,
    );
  }
  const stateBytes = decodeBase64Flexible(raw.state);
  if (stateBytes.byteLength < STATE_SIZE) {
    throw new Error(
      `key template state is ${stateBytes.byteLength} bytes, want at least ${STATE_SIZE}`,
    );
  }

  const b = new Uint8Array(CTX_SIZE);
  b.set(ctxBytes.subarray(0, CTX_SIZE));
  const w = new Uint32Array(CTX_SIZE >>> 2);
  const ctxDv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < w.length; i++) {
    w[i] = ctxDv.getUint32(i * 4, true);
  }

  const stInit = new Uint32Array(ST_SIZE);
  const stDv = new DataView(
    stateBytes.buffer,
    stateBytes.byteOffset,
    stateBytes.byteLength,
  );
  for (const off of ST_SLOTS) {
    if (off >= ST_SIZE) continue;
    const pos = STATE_SIZE - off;
    stInit[off] = stDv.getUint32(pos, true);
  }

  const r1: R1Entry = {
    rdx: typeof raw.rdx === "string" ? parseRegisterLow32(raw.rdx) : 0,
    rcx: typeof raw.rcx === "string" ? parseRegisterLow32(raw.rcx) : 0,
    rax: typeof raw.rax === "string" ? parseRegisterLow32(raw.rax) : 0,
    r9: typeof raw.r9 === "string" ? parseRegisterLow32(raw.r9) : 0,
    rbp: typeof raw.rbp === "string" ? parseRegisterLow32(raw.rbp) : 0,
  };

  const tmpl: X86WhiteBoxTemplate = { ctx: { b, w }, stInit, r1 };
  const extracted = await extractX86AesKey(tmpl);
  if (extracted) {
    return extracted;
  }
  return { kind: "x86-whitebox", tmpl };
}
