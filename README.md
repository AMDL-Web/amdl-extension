# amdl-extension

A lightweight Chrome (Manifest V3) extension that integrates directly into `https://music.apple.com` to download Apple Music tracks and albums in the browser — with no local proxy or `ffmpeg` required.

## Features

- **Native-feeling in-page controls on `music.apple.com`**: places icon-only download buttons right next to Apple Music's native library controls in catalog & library album headers, catalog & library playlist headers, song headers, track rows (hover/active reveal with zero row-height shift), and `•••` / right-click context menus (including track rows, page headers, sidebar pins, and `/library/albums` & `/library/recently-added` lockup grids), localised automatically (`zh-Hans`, `zh-Hant`, `ja`, `en`) and theme-matched to light/dark mode.
- **Zero-config AAC-LC mode (default)**: works out of the box when signed in to `music.apple.com`. Uses your browser session (`MusicKit` / `media-user-token`) + pure-TypeScript Widevine L3 CDM & CENC AES-128-CTR on WebCrypto + pure-TypeScript fMP4→M4A flattening & iTunes tagging to download 256 kbps AAC-LC tracks.
- **Optional Wrapper mode (full quality unlocked)**: configure a wrapper endpoint (e.g. `http://wrapper.lan`, with optional Bearer token) in Extension Options to unlock codec/quality selection (`alac` up to 24-bit/192 kHz, `aac`, `aac-binaural`, `aac-downmix`, `ec3` Dolby Atmos, `ac3`, and `aac-lc` fallback). Negotiates compact 119-byte `/key?format=aes128cbc` keys with `native-lite` (and algebraically extracts + 3-block self-verifies AES-128-CBC keys from legacy x86 wrapper templates), then decrypts via native WebCrypto `SubtleCrypto` AES-128-CBC — zero WebAssembly, zero Web Workers, and no `'wasm-unsafe-eval'` CSP.
- **Rich metadata & naming**: embeds iTunes tags (`©nam`, `©ART`, `©alb`, `aART`, `©wrt`, `trkn`, `disk`, `rtng`, `plID`, `atID`, `----` custom tags), cover art (`covr`), and line- or word-timed LRC lyrics (`©lyr`, with optional translation/pronunciation) with separate customizable templates for albums/songs (`Apple Music/{albumArtist}/{album}/{songNumber:02}. {title}.m4a`) and playlists (`Apple Music/Playlists/{playlistName}/{playlistIndex:02}. {title}.m4a`, while keeping each track's real album tags).
- **Extension popup & options**: inspect active/queued downloads, cancel or retry individual jobs, test wrapper connectivity & regions, and tune quality, lyrics, cover, concurrency, and filename templates.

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

### Zero-config (No Wrapper)

1. Sign in to `https://music.apple.com`.
2. Navigate to any catalog album, library album (`/library/albums/...`), catalog playlist, library playlist (`/library/playlist/...`), song page, or library grid (`/library/albums`, `/library/recently-added`).
3. Click the circular **Download** icon next to the Add to Library button (header), hover a track row to click its row download icon, or open any `•••` / right-click context menu and choose **Download** / **Download album** / **Download playlist**.
4. Track progress in the subtle progress ring or the extension popup; files save directly via Chrome's download manager. Note: user-uploaded library tracks without an Apple Music catalog match are skipped and reported.

### Wrapper Mode (ALAC / Atmos / FairPlay)

1. Open the extension's **Options** page (via popup ⚙ button or `chrome://extensions`).
2. Enter your **Wrapper URL** (e.g. `http://wrapper.lan`) and optional **Bearer Token**.
3. Click **Test connection** and approve the host permission prompt for that wrapper origin.
4. Select your preferred codec (`ALAC`, `AAC`, `Dolby Atmos`, etc.), ALAC caps, lyrics/cover preferences, and click **Save Settings**.

## Development & Tests

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm package   # release/amdl-extension-v<version>.zip + SHA256SUMS
```

### Node Reference CLI

The chrome-free `src/core/` pipeline can also be invoked directly from Node (v22.18+ / v26+) for verification against a wrapper:

```bash
node scripts/cli.ts \
  --id "https://music.apple.com/cn/album/1580904295?i=1580904297" \
  --codec alac \
  --wrapper http://wrapper.lan \
  --out /tmp/amdl-ts-cli
```

## Architecture & Privacy Notes

- See [docs/DESIGN.md](docs/DESIGN.md) and [docs/HANDOFF.md](docs/HANDOFF.md) for the full architecture, transport verification, and benchmarks.
- Apple session tokens (`developerToken`, `media-user-token`) are held strictly in offscreen memory and are never logged or persisted to storage.
- Optional wrapper bearer tokens are stored only in `chrome.storage.local` (never `chrome.storage.sync`).

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0).

Third-party attributions:
- Pure-TypeScript x86_64 FairPlay round-chain used for legacy template key extraction, 3-block self-verification, and fallback (`src/core/fairplay/x86-rounds.ts`) translated from `AMDL-Web/amcore-go/fairplay` / `github.com/WorldObservationLog/Temari` (`bindings/go@v0.5.1`, MIT License — see `third_party/temari/LICENSE`).
- Widevine L3 CDM / WVD protocol port in `src/core/widevine/` adapted from `github.com/iyear/gowidevine` (`v0.1.3`, GPL-3.0).
