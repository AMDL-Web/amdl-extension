# Changelog

## [0.9.2](https://github.com/AMDL-Web/amdl-extension/compare/v0.9.1...v0.9.2) (2026-12-13)


### Bug Fixes

* **downloads:** trigger non-saveAs blobs via offscreen anchor with SW filename upgrade ([#12](https://github.com/AMDL-Web/amdl-extension/issues/12)) ([6e48c94](https://github.com/AMDL-Web/amdl-extension/commit/6e48c9461e75b201ea8d4a161a05fd4ecf18ad90)), closes [#9](https://github.com/AMDL-Web/amdl-extension/issues/9)

## [0.9.1](https://github.com/AMDL-Web/amdl-extension/compare/v0.9.0...v0.9.1) (2026-12-13)


### Bug Fixes

* **auth,downloads:** sync SP provisioning clock and preserve download filenames ([#10](https://github.com/AMDL-Web/amdl-extension/issues/10)) ([73b9ecb](https://github.com/AMDL-Web/amdl-extension/commit/73b9ecbbd06c0c98b523b26a0b6d88dc1d6d35a1))

## [0.9.0](https://github.com/AMDL-Web/amdl-extension/compare/v0.1.2...v0.9.0) (2026-12-11)


### Features

* **core:** switch to standalone amcore-hiro-ts core with login-only Wisp relay ([300981d](https://github.com/AMDL-Web/amdl-extension/commit/300981dd9e75f511f8da04717fa97a30fbf14fd0))
* standalone amcore-hiro-ts core, in-repo Wisp relay, and redesigned UI (v0.9.0) ([58ecca5](https://github.com/AMDL-Web/amdl-extension/commit/58ecca5cf5111100d30f838fbbc40816c2e8c811))
* **ui:** replace wrapper settings with standalone Apple ID sign-in and 2FA UI ([0343084](https://github.com/AMDL-Web/amdl-extension/commit/0343084e0fddce416693aac0be7b1dc1403c2848))
* **wisp:** move wisp-amdl Cloudflare Worker relay into repo ([e02f6a6](https://github.com/AMDL-Web/amdl-extension/commit/e02f6a6f21b14bee02d720e6ced36b493849891f))


### Refactoring

* **popup:** refine popup layout with hairline rows and tabular metrics ([ea546e0](https://github.com/AMDL-Web/amdl-extension/commit/ea546e033485dd5256289d0c0e11ab839f5faeed))

## [0.1.2](https://github.com/AMDL-Web/amdl-extension/compare/v0.1.1...v0.1.2) (2026-12-06)


### Performance

* **fairplay:** replace temari-wasm worker pool with WebCrypto AES-128-CBC and compact /key negotiation ([#4](https://github.com/AMDL-Web/amdl-extension/issues/4)) ([2b76510](https://github.com/AMDL-Web/amdl-extension/commit/2b76510f35daf0416ffd6b150453e0c742863774))

## [0.1.1](https://github.com/AMDL-Web/amdl-extension/compare/v0.1.0...v0.1.1) (2026-11-27)


### Documentation

* point release links at the AMDL-Web organization ([050403a](https://github.com/AMDL-Web/amdl-extension/commit/050403ad9773682a55357f7d7395695001d3e910))

## 0.1.0 (2026-11-27)


### Features

* **content:** add native-matched header, row, and context-menu controls and harden lifecycle ([20feff6](https://github.com/LYJW131/amdl-extension/commit/20feff682b16db37aa1369a838846c5df8fa4543))
* **content:** use a distinct downloaded glyph instead of a checkmark ([48b3c77](https://github.com/LYJW131/amdl-extension/commit/48b3c77f448187ab4dc8114b1d4dcc859cc84aff))
* **core:** add library album, library playlist, and catalog playlist support ([51c378a](https://github.com/LYJW131/amdl-extension/commit/51c378a0f6bb9acca030b2a80197d6f5c583f85d))
* **i18n:** localise popup, options and manifest in English, Chinese and Japanese ([8836886](https://github.com/LYJW131/amdl-extension/commit/88368867042ca3a6420b21a2d4be240a7b381d5c))
* **m0:** scaffold MV3 extension, temari-wasm crate, and M0 transport spike ([e1bf9c4](https://github.com/LYJW131/amdl-extension/commit/e1bf9c402b4bebd3cdb16a10504198ddeebdb78a))
* **m1:** implement chrome-free core pipeline, pure-TS MP4 flatten/tag, and Node CLI ([a2c361e](https://github.com/LYJW131/amdl-extension/commit/a2c361e263c755333676de1143a6fa181bdb95d7))
* **m2:** implement pure-TS Widevine L3 CDM and CENC AES-CTR decryptor ([2ae47a1](https://github.com/LYJW131/amdl-extension/commit/2ae47a1567c4bcd41467a086ac1fc7f982f71fc8))
* **m3:** implement MV3 extension runtime, worker pool, in-page UI, popup, and options ([c43df99](https://github.com/LYJW131/amdl-extension/commit/c43df996bf60f163f7763d749ff1646822606518))
* **settings:** change defaults to word-timed lyrics, translation, 5000px cover and 4 parallel tracks ([b3322a0](https://github.com/LYJW131/amdl-extension/commit/b3322a01f879dbb2f2e9edae5edbd393a953e438))
* **ui:** adopt the amdl.dev brand in icons, popup and options ([38b57d1](https://github.com/LYJW131/amdl-extension/commit/38b57d10c4d3656e8469fcd5ae72bc2099e921c7))


### Bug Fixes

* **content:** keep native header and row layout untouched ([25a6501](https://github.com/LYJW131/amdl-extension/commit/25a6501141de8ff68358a407eb90e62ebdca52cf))
* download only saved tracks of library albums and smooth progress rings ([264e3de](https://github.com/LYJW131/amdl-extension/commit/264e3de791b7b849fd9032ea979a97a32261b668))
* keep .m4a filenames on macOS and sync collection headers ([a905c83](https://github.com/LYJW131/amdl-extension/commit/a905c83b17757c58e8c51465920a7fda2df679f1))


### Documentation

* add v1 Chrome MV3 technical design ([91367e6](https://github.com/LYJW131/amdl-extension/commit/91367e6cd7c9598d4c6d9eecb918228699f57d61))
* **design:** record logged-in webPlayback verification ([faddc4e](https://github.com/LYJW131/amdl-extension/commit/faddc4ec8bd9a2419214b1996f53c1b625a2608e))
* document library/playlist support, native UI placement, and live findings ([2b27662](https://github.com/LYJW131/amdl-extension/commit/2b276621b8d521ea6895d53da4529d83c7aabc51))
