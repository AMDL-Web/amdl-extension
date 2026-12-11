# amdl-extension

Standalone Chrome Manifest V3 extension that injects download controls directly into `https://music.apple.com`:
- **Zero-config mode (no native account signed in)**: downloads 256 kbps `aac-lc` directly using the user's logged-in Apple Music web session (Widevine L3 software CDM + `amcore-hiro-ts/mp4` AMDL-aligned progressive faststart M4A muxing & tagging).
- **Standalone native mode (signed in with Apple ID inside the extension)**: unlocks codec/quality selection (`alac` up to 24-bit/192 kHz Hi-Res, `aac`, `aac-binaural`, `aac-downmix`, `ec3` Dolby Atmos, `ac3`, `aac-lc` fallback) powered by `SyngUp/amcore-hiro-ts`. Uses an ephemeral Wisp v1 relay (`wss://wisp.amdl.dev/wisp/` by default) **only** during Apple ID sign-in/provisioning, closing it immediately afterward; all post-login Store requests (`subPlaybackDispatch`, `/music/fps`, `bag.xml`, `ampTokens`, `checkSession`) execute directly from the Service Worker via `declarativeNetRequest` session rules, and FairPlay decryption runs on batched WebCrypto `SubtleCrypto` AES-128-CBC.

## Conventions

- Repository content (code, comments, docs, commit messages) is English; communicate with lyjw in Simplified Chinese.
- Commits follow Conventional Commits (`type(scope): summary`), preserving the user's git identity and signing settings.
- License is **AGPL-3.0** (`LICENSE`).
- Never hardcode, log, or persist secrets (`media-user-token`, `Authorization`, `X-Apple-*`, `passwordToken`, `cookies`, `dsid`) in console logs or committed files.
- Never modify `~/Music/AMDL` or `~/.config/AMDL`.
- Validate generated `.m4a` outputs against `ffmpeg -v error -i <file> -f null -` and `ffprobe` (audio stream, duration, faststart layout, tags, embedded cover & lyrics).
