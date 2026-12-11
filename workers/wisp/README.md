# amdl-wisp-relay (`wisp.amdl.dev`)

Source code for the zero-knowledge [Wisp v1](https://github.com/MercuryWorkshop/wisp-protocol) TCP relay used by `amdl-extension` strictly during Apple ID sign-in and device provisioning.

## Security & Privacy Model

- **Zero-knowledge TLS tunnel**: The extension establishes TLS 1.3 end-to-end inside the browser (`amcore-hiro-ts/net`). This Worker forwards raw encrypted TCP bytes over `cloudflare:sockets` and never terminates TLS, so it cannot read Apple IDs, passwords, 2FA codes, cookies, or tokens.
- **Strict destination allowlist**: Outbound TCP connections are restricted exclusively to `*.apple.com:443` and `*.mzstatic.com:443`.
- **Login-only**: The extension opens the WebSocket only while signing in or provisioning a device and closes it immediately in `finally`. Post-login Apple Music requests and media downloads never touch this relay.
- **Abuse limits**: 24 concurrent streams per WebSocket, token-bucket connect rate limiting (30 burst, 5/s refill), and 120 s idle stream timeout.

## Automated Deployment (Cloudflare Workers Builds)

The default public instance (`wss://wisp.amdl.dev/wisp/`) is built and deployed directly from this directory via Cloudflare Workers Builds:

- **Root directory**: `workers/wisp`
- **Build command**: `pnpm typecheck`
- **Deploy command**: `pnpm exec wrangler deploy`
- **Watch paths**: `workers/wisp/*`

## Self-Hosting

```bash
cd workers/wisp
pnpm install
```

Update `name`, `routes` (or set `"workers_dev": true` and remove `routes`) in [`wrangler.jsonc`](./wrangler.jsonc), then deploy to your own Cloudflare account:

```bash
pnpm run deploy
```

Set your deployed URL (`wss://<your-host>/wisp/`) in the extension's **Options → Login relay** field.
