import { describe, expect, it } from "vitest";
import {
  FASTSTART_FREE_PADDING_BYTES,
  eachBox,
  findChild,
  readMP4Tags,
} from "amcore-hiro-ts/mp4";
import {
  buildAmdlExtensionTags,
  muxDecryptedFmp4ToM4a,
  splitDecryptedFmp4,
} from "../src/core/mp4/amcore-mux.ts";
import {
  be32,
  boxBytes,
  concatBytes,
  fullBoxBytes,
  writeU32,
} from "../src/core/mp4/box.ts";
import type { Song } from "../src/core/types.ts";

function buildAudioSampleEntry(
  type: string,
  extraChildren: Uint8Array[],
): Uint8Array {
  const pre = new Uint8Array(28);
  pre[7] = 1; // dataRefIndex = 1
  pre[17] = 2; // channelCount = 2
  pre[19] = 16; // sampleSize = 16
  writeU32(pre, 24, 44100 << 16);
  return boxBytes(type, pre, ...extraChildren);
}

function buildSinf(origFormat: string, scheme: string): Uint8Array {
  const frma = boxBytes("frma", new TextEncoder().encode(origFormat));
  const schm = fullBoxBytes(
    "schm",
    0,
    0,
    new TextEncoder().encode(scheme),
    be32(0x00010000),
  );
  const tencBody = new Uint8Array(20);
  tencBody[2] = 1; // defaultIsProtected = 1
  tencBody[3] = 8; // defaultPerSampleIVSize = 8
  const tenc = fullBoxBytes("tenc", 0, 0, tencBody);
  const schi = boxBytes("schi", tenc);
  return boxBytes("sinf", frma, schm, schi);
}

function buildSynthFmp4(opts: {
  codec: string;
  encrypted?: boolean;
  elstMediaTime?: number;
}): { raw: Uint8Array; samples: Uint8Array[] } {
  const ftyp = boxBytes(
    "ftyp",
    new TextEncoder().encode("iso5"),
    be32(0),
    new TextEncoder().encode("iso5mp41"),
  );

  const mvhdBody = new Uint8Array(96);
  writeU32(mvhdBody, 8, 90000);
  writeU32(mvhdBody, 92, 2);
  const mvhd = fullBoxBytes("mvhd", 0, 0, mvhdBody);

  const tkhdBody = new Uint8Array(80);
  writeU32(tkhdBody, 8, 1);
  const tkhd = fullBoxBytes("tkhd", 0, 3, tkhdBody);

  const mdhdBody = new Uint8Array(20);
  writeU32(mdhdBody, 8, 44100);
  const mdhd = fullBoxBytes("mdhd", 0, 0, mdhdBody);

  const esds = fullBoxBytes("esds", 0, 0, new Uint8Array([3, 4, 0, 1, 0, 0]));
  const sinf = buildSinf(opts.codec, "cbcs");
  const entryType = opts.encrypted ? "enca" : opts.codec;
  const entryChildren = opts.encrypted ? [esds, sinf] : [esds];
  const entry1 = buildAudioSampleEntry(entryType, entryChildren);
  const stsd = fullBoxBytes("stsd", 0, 0, be32(1), entry1);
  const stbl = boxBytes(
    "stbl",
    stsd,
    fullBoxBytes("stts", 0, 0, be32(0)),
    fullBoxBytes("stsc", 0, 0, be32(0)),
    fullBoxBytes("stsz", 0, 0, be32(0), be32(0)),
    fullBoxBytes("stco", 0, 0, be32(0)),
  );
  const minf = boxBytes("minf", stbl);
  const hdlrBody = new Uint8Array(21);
  hdlrBody.set(new TextEncoder().encode("soun"), 4);
  const hdlr = fullBoxBytes("hdlr", 0, 0, hdlrBody);
  const mdia = boxBytes("mdia", mdhd, hdlr, minf);

  const trakChildren: Uint8Array[] = [tkhd];
  if (opts.elstMediaTime !== undefined) {
    const elstBody = concatBytes([
      be32(1),
      be32(0),
      be32(opts.elstMediaTime >>> 0),
      be32(1 << 16),
    ]);
    trakChildren.push(boxBytes("edts", fullBoxBytes("elst", 0, 0, elstBody)));
  }
  trakChildren.push(mdia);

  const trak = boxBytes("trak", ...trakChildren);
  const trex = fullBoxBytes(
    "trex",
    0,
    0,
    be32(1),
    be32(1),
    be32(1024),
    be32(0),
    be32(0),
  );
  const mvex = boxBytes("mvex", trex);
  const moov = boxBytes("moov", mvhd, trak, mvex);

  const sample1 = new Uint8Array(64).fill(0x21);
  const sample2 = new Uint8Array(48).fill(0x42);

  // Build 1 fragment with 2 samples (trun flags: data_offset=1, duration=0x100, size=0x200)
  const tfhd = fullBoxBytes("tfhd", 0, 0x020000, be32(1));
  const trunPlaceholder = fullBoxBytes(
    "trun",
    0,
    0x000301,
    be32(2),
    be32(0), // dataOffset patched below
    be32(2048),
    be32(sample1.length),
    be32(2048),
    be32(sample2.length),
  );
  const mfhd = fullBoxBytes("mfhd", 0, 0, be32(1));
  const traf = boxBytes("traf", tfhd, trunPlaceholder);
  const moof = boxBytes("moof", mfhd, traf);

  // Patch trun data_offset = moof.length + 8 (mdat header)
  const dataOffset = moof.length + 8;
  const trunOff = moof.length - trunPlaceholder.length + 16;
  writeU32(moof, trunOff, dataOffset);

  const mdat = boxBytes("mdat", sample1, sample2);
  return {
    raw: concatBytes([ftyp, moov, moof, mdat]),
    samples: [sample1, sample2],
  };
}

function makeSampleSong(): Song {
  return {
    id: "1580904297",
    name: "生命線",
    artistName: "ReoNa & Guest",
    artists: ["ReoNa", "Guest"],
    albumName: "月姫 -A piece of blue glass moon- THEME SONG E.P.",
    composerName: "毛蟹",
    genreNames: ["Anime", "J-Pop"],
    releaseDate: "2021-09-01",
    trackNumber: 1,
    discNumber: 1,
    trackCount: 4,
    discCount: 1,
    durationInMillis: 245000,
    isrc: "JPU902102345",
    contentRating: "clean",
    hasLyrics: true,
    appleDigitalMaster: true,
    artworkUrl: "",
    albumArtworkUrl: "",
    artistArtworkUrl: "",
    enhancedHls: "",
    albumId: "1580904295",
    albumArtist: "ReoNa",
    albumArtists: ["ReoNa"],
    albumArtistId: "1401190657",
    albumRelease: "2021-09-01",
    copyright: "℗ 2021 SACRA MUSIC",
    recordLabel: "SACRA MUSIC",
    upc: "4547366518429",
    artistId: "1401190657",
    artistUrl: "",
    hiResLossless: true,
    audioTraits: ["lossless", "hi-res-lossless"],
    url: "",
  };
}

describe("amcore-hiro-ts AMDL-aligned progressive M4A mux & tagging", () => {
  it("muxes decrypted fMP4 to canonical faststart ftyp -> moov (with 16 KiB meta free padding) -> mdat with full AMDL tags", () => {
    const { raw } = buildSynthFmp4({
      codec: "mp4a",
      encrypted: true,
      elstMediaTime: 2112,
    });
    const song = makeSampleSong();
    const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const lyrics = "[00:01.00]Line one\n[00:05.00]Line two";

    const split = splitDecryptedFmp4(raw);
    expect(split.fragments.length).toBe(1);

    const res = muxDecryptedFmp4ToM4a(raw, song, lyrics, cover);
    expect(res.data.byteLength).toBeGreaterThan(FASTSTART_FREE_PADDING_BYTES);

    const topTypes: string[] = [];
    eachBox(res.data, 0, res.data.byteLength, (b) => {
      topTypes.push(b.type);
    });
    expect(topTypes).toEqual(["ftyp", "moov", "mdat"]);
    const moov = findChild(res.data, 0, res.data.byteLength, "moov")!;
    const udta = findChild(res.data, moov.dataStart, moov.end, "udta")!;
    const meta = findChild(res.data, udta.dataStart, udta.end, "meta")!;
    const metaFree = findChild(res.data, meta.dataStart + 4, meta.end, "free");
    expect(metaFree?.size).toBe(FASTSTART_FREE_PADDING_BYTES);

    // Round-trip verify all AMDL tags via amcore-hiro-ts's MP4 tag reader
    const readBack = readMP4Tags(res.data);
    expect(readBack.title).toBe("生命線");
    expect(readBack.titleSort).toBe("生命線");
    expect(readBack.artist).toBe("ReoNa & Guest");
    expect(readBack.albumArtist).toBe("ReoNa");
    expect(readBack.album).toBe(song.albumName);
    expect(readBack.composer).toBe("毛蟹");
    expect(readBack.genre).toBe("Anime");
    expect(readBack.date).toBe("2021-09-01");
    expect(readBack.copyright).toBe("℗ 2021 SACRA MUSIC");
    expect(readBack.trackNumber).toBe(1);
    expect(readBack.trackTotal).toBe(4);
    expect(readBack.discNumber).toBe(1);
    expect(readBack.discTotal).toBe(1);
    expect(readBack.advisory).toBe(2);
    expect(readBack.catalogId).toBe(1580904297);
    expect(readBack.itunesAlbumId).toBe(1580904295);
    expect(readBack.itunesArtistId).toBe(1401190657);
    expect(readBack.lyrics).toBe(lyrics);
    expect(readBack.cover?.byteLength).toBe(cover.byteLength);
    expect(readBack.custom?.ISRC).toBe("JPU902102345");
    expect(readBack.custom?.UPC).toBe("4547366518429");
    expect(readBack.custom?.LABEL).toBe("SACRA MUSIC");
    expect(readBack.custom?.PERFORMER).toBe("ReoNa & Guest");
    expect(readBack.custom?.RELEASETIME).toBe("2021-09-01");
    expect(readBack.custom?.ARTISTS).toBe("ReoNa");
    expect(readBack.multiCustom?.ARTISTS).toEqual(["Guest"]);
  });

  it("sets compilation flag on tags when song.isCompilation is true", () => {
    const song = { ...makeSampleSong(), isCompilation: true };
    const tags = buildAmdlExtensionTags(song);
    expect(tags.compilation).toBe(true);
  });
});
