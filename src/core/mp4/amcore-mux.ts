/**
 * Bridges decrypted in-place fMP4 buffers (from WebCrypto FairPlay or Widevine
 * CENC decryption) into `amcore-hiro-ts`'s AMDL-aligned progressive M4A muxer
 * and iTunes/freeform tagger (`ftyp -> moov -> free(16 KiB) -> mdat`, ALAC
 * terminator repair, Sound Check `ludt`, `sgpd`/`sbgp`, `elst`, and full AMDL
 * metadata tags).
 */

import type { CatalogSong } from "amcore-hiro-ts/ampapi";
import { buildAmdlTrackTags } from "amcore-hiro-ts/downloader";
import {
  eachBox,
  muxProgressiveM4A,
  transformInitSegment,
  type MP4TrackTags,
  type ProgressiveMuxResult,
} from "amcore-hiro-ts/mp4";
import type { Song } from "../types.ts";

export function songToCatalogSong(song: Song): CatalogSong {
  return {
    id: song.id,
    name: song.name,
    artistName: song.artistName,
    artists: song.artists,
    albumName: song.albumName,
    albumArtist: song.albumArtist || song.artistName,
    albumArtists: song.albumArtists,
    composerName: song.composerName || undefined,
    genreNames: song.genreNames,
    releaseDate: song.releaseDate || undefined,
    albumRelease: song.albumRelease || undefined,
    trackNumber: song.trackNumber > 0 ? song.trackNumber : undefined,
    discNumber: song.discNumber > 0 ? song.discNumber : undefined,
    trackCount: song.trackCount > 0 ? song.trackCount : undefined,
    discCount: song.discCount > 0 ? song.discCount : undefined,
    durationInMillis: song.durationInMillis > 0 ? song.durationInMillis : undefined,
    isrc: song.isrc || undefined,
    contentRating: song.contentRating || undefined,
    hasLyrics: song.hasLyrics,
    appleDigitalMaster: song.appleDigitalMaster,
    hiResLossless: song.hiResLossless,
    artworkUrl: song.artworkUrl || undefined,
    albumArtworkUrl: song.albumArtworkUrl || undefined,
    enhancedHls: song.enhancedHls || undefined,
    albumId: song.albumId || undefined,
    artistId: song.artistId || undefined,
    copyright: song.copyright || undefined,
    recordLabel: song.recordLabel || undefined,
    upc: song.upc || undefined,
    audioTraits: song.audioTraits,
    url: song.url || undefined,
    isCompilation: song.isCompilation,
  };
}

export function buildAmdlExtensionTags(
  song: Song,
  lyrics?: string,
  cover?: Uint8Array,
): MP4TrackTags {
  const tags = buildAmdlTrackTags({
    id: song.id,
    songMeta: songToCatalogSong(song),
    cover: cover && cover.byteLength > 0 ? cover : undefined,
    lyrics: lyrics && lyrics.trim() !== "" ? lyrics : undefined,
  });
  if (song.isCompilation) {
    tags.compilation = true;
  }
  return tags;
}

/**
 * Splits a contiguous decrypted fMP4 buffer (`[ftyp, moov, ..., moof, mdat, ...]`)
 * into its init segment and zero-copy `(moof, mdat)` fragment slices.
 */
export function splitDecryptedFmp4(buf: Uint8Array): {
  rawInit: Uint8Array;
  fragments: Uint8Array[];
} {
  let initEnd = -1;
  let pendingMoofStart = -1;
  const fragments: Uint8Array[] = [];

  eachBox(buf, 0, buf.byteLength, (b) => {
    if (b.type === "moof") {
      if (initEnd < 0) initEnd = b.start;
      pendingMoofStart = b.start;
    } else if (b.type === "mdat" && pendingMoofStart >= 0) {
      fragments.push(buf.subarray(pendingMoofStart, b.end));
      pendingMoofStart = -1;
    }
  });

  if (initEnd <= 0) {
    throw new Error("amcore-mux: decrypted fMP4 missing moof fragments");
  }
  if (fragments.length === 0) {
    throw new Error("amcore-mux: decrypted fMP4 contains no moof/mdat fragments");
  }

  return {
    rawInit: buf.subarray(0, initEnd),
    fragments,
  };
}

export function muxDecryptedFmp4ToM4a(
  decryptedBuf: Uint8Array,
  song: Song,
  lyrics?: string,
  cover?: Uint8Array,
): ProgressiveMuxResult {
  const { rawInit, fragments } = splitDecryptedFmp4(decryptedBuf);
  const cleanInit = transformInitSegment(rawInit, 0);
  const tags = buildAmdlExtensionTags(song, lyrics, cover);
  return muxProgressiveM4A(cleanInit, fragments, tags, {
    faststart: true,
    repairAlac: true,
    concealAlacEscape: true,
  });
}
