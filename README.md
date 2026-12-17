# amdl-extension

A standalone Chrome (Manifest V3) extension that integrates directly into `https://music.apple.com` to download Apple Music songs, albums, and playlists as tagged `.m4a` files — with no external wrapper daemon, no local proxy, no WebAssembly, and no `ffmpeg` required.

## Features

- **Native-feeling in-page controls on `music.apple.com`**: places icon-only download buttons right next to Apple Music's native library controls in catalog & library album headers, catalog & library playlist headers, song headers, track rows (hover/active reveal with zero row-height shift), and `•••` / right-click context menus (including track rows, page headers, sidebar pins, and `/library/albums` & `/library/recently-added` lockup grids), localised automatically (`zh-Hans`, `zh-Hant`, `ja`, `en`) and theme-matched to light/dark mode.
- **Zero-config AAC-LC mode (default)**: works out of the box when signed in to `music.apple.com`. Uses your browser session (`MusicKit` / `media-user-token`) + pure-TypeScript Widevine L3 CDM & CENC AES-128-CTR on WebCrypto to download 256 kbps AAC-LC tracks.
- **Standalone Native Apple ID sign-in (Lossless, Hi-Res ALAC & Dolby Atmos)**: sign in directly in Extension Settings with your Apple ID (supporting 6-digit 2FA, multi-account regions, and `device.json` / `session.json` import/export) powered by [`amcore-hiro-ts`](https://github.com/SyngUp/amcore-hiro-ts).
  - Unlocks `alac` (up to 24-bit/192 kHz Hi-Res), `aac`, `aac-binaural`, `aac-downmix`, `ec3` (Dolby Atmos), `ac3`, and `aac-lc` fallback.
  - **Login-only Wisp relay**: a zero-knowledge Wisp v1 TCP relay (default `wss://wisp.amdl.dev/wisp/`, source in [`AMDL-Web/apple-music-downloader/workers/wisp`](https://github.com/AMDL-Web/apple-music-downloader/tree/main/workers/wisp) auto-deployed via Cloudflare Workers Builds, and customizable in Settings) is used **only** during Apple ID sign-in/provisioning (for Apple's private GSA root CA and manual `302` / `Set-Cookie` handling) and closed immediately afterward. All post-login dispatch, FairPlay SPC/CKC key exchange, lyrics, covers, and audio downloads connect directly to Apple servers from Chrome.
  - **Hardware-accelerated FairPlay decryption**: decrypts FairPlay samples in place via batched WebCrypto `SubtleCrypto` AES-128-CBC (>1 GB/s, zero WebAssembly, zero Web Workers).
- **AMDL-aligned progressive faststart M4A & tagging**: powered by `amcore-hiro-ts/mp4` (`ftyp -> moov -> free(16 KiB) -> mdat` faststart layout, ALAC terminator repair & escape-frame concealment, Sound Check `ludt`, `sgpd`/`sbgp`, `elst`, full iTunes/freeform tags including sort tags, `ISRC`, `UPC`, `LABEL`, `PERFORMER`, `RELEASETIME`, `ARTISTS`, `ALBUMARTISTS`, `cnID`, embedded cover art `covr`, and line- or word-timed LRC lyrics `©lyr`).
- **Extension popup & options**: inspect active/queued downloads, cancel or retry individual jobs, manage signed-in Apple accounts, and tune quality, lyrics, cover, concurrency, and filename templates.

## Install

1. Download `amdl-extension-vX.Y.Z.zip` from the latest [GitHub Release](https://github.com/AMDL-Web/amdl-extension/releases/latest) and unzip it (it contains an `amdl-extension/` folder; keep it in a permanent location).
2. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked** and select the `amdl-extension/` folder.
3. To update, unzip the new release over the same folder and click **Reload** on the extension card.

The extension UI follows Chrome's language (English, 简体中文, 日本語); in-page controls follow the Apple Music page language.

## Releases

Releases are automated with [release-please](https://github.com/googleapis/release-please): Conventional Commits on `main` keep a release PR up to date (version in `package.json`, `CHANGELOG.md`). Merging it tags `vX.Y.Z`, creates the GitHub Release and attaches the extension zip with `SHA256SUMS`. The manifest version is stamped from `package.json` at build time.

## Build & Load Unpacked

```bash
pnpm install
pnpm build
```

1. Open `chrome://extensions` in Chromium / Google Chrome.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select the generated `dist/` directory.

## Usage

### Zero-config (No Sign-In Needed)

1. Sign in to `https://music.apple.com`.
2. Navigate to any catalog album, library album (`/library/albums/...`), catalog playlist, library playlist (`/library/playlist/...`), song page, or library grid (`/library/albums`, `/library/recently-added`).
3. Click the circular **Download** icon next to the Add to Library button (header), hover a track row to click its row download icon, or open any `•••` / right-click context menu and choose **Download** / **Download album** / **Download playlist**.
4. Track progress in the subtle progress ring or the extension popup; files save directly via Chrome's download manager.

### Standalone Native Mode (ALAC / Hi-Res / Dolby Atmos)

1. Open the extension's **Options** page (via popup settings icon or `chrome://extensions`).
2. Sign in with your **Apple ID** and password (enter the 6-digit 2FA code if prompted), or click **Import session** to reuse an existing Hiro / AMDL `device.json` + `session.json` pair without consuming another Apple device slot.
3. Optionally customize the **Login relay** (Wisp v1 URL; defaults to `wss://wisp.amdl.dev/wisp/` and is used strictly during sign-in).
4. Select your preferred codec (`ALAC`, `Dolby Atmos`, `AAC`, etc.), ALAC sample rate / bit depth caps, and lyrics/cover preferences (settings save automatically).

## Development & Tests

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm package   # release/amdl-extension-v<version>.zip + SHA256SUMS
```

### Node Reference CLI

The chrome-free `src/core/` pipeline can also be invoked directly from Node (v22.18+ / v26+) using an existing `device.json` + `session.json` directory:

```bash
node scripts/cli.ts \
  --id "https://music.apple.com/jp/album/1760452190?i=1760452193" \
  --codec alac \
  --account-dir /path/to/account-dir \
  --out /tmp/amdl-ts-cli
```

## Architecture & Privacy Notes

- Native Apple Music account credentials (`device` + `session`) are stored locally in extension IndexedDB (`amdl-extension-native`) and are never synced or sent to third-party servers.
- During sign-in, TLS 1.3 runs end-to-end in TypeScript over the Wisp v1 TCP relay (`amcore-hiro-ts/net`), so the relay only sees opaque TLS ciphertext and cannot read your Apple ID, password, cookies, or tokens; the WebSocket closes immediately when sign-in completes. The relay source code is maintained in [`AMDL-Web/apple-music-downloader/workers/wisp`](https://github.com/AMDL-Web/apple-music-downloader/tree/main/workers/wisp) and built directly onto `wisp.amdl.dev` via Cloudflare Workers Builds (or you can self-host your own instance).
- Web page tokens (`developerToken`, `media-user-token`) are held strictly in offscreen memory and are never logged or persisted.

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0).

Third-party attributions:
- Native Apple Music auth, FairPlay SPC/CKC, Wisp/TLS 1.3, and AMDL-aligned progressive M4A muxing/tagging powered by [`SyngUp/amcore-hiro-ts`](https://github.com/SyngUp/amcore-hiro-ts) (AGPL-3.0).
- Widevine L3 CDM / WVD protocol port in `src/core/widevine/` adapted from `github.com/iyear/gowidevine` (`v0.1.3`, GPL-3.0).
