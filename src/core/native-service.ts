/**
 * Standalone native Apple Music account & FairPlay key service backed by
 * `amcore-hiro-ts`.
 *
 * Transport split:
 * - **Sign-in / provisioning ONLY**: opens an ephemeral `PureTsWispHttpClient`
 *   to the configured Wisp v1 relay (default `wss://wisp.amdl.dev/wisp/`) so
 *   GSA private Root CA + manual 302 pod redirects + `Set-Cookie` work in the
 *   browser, then immediately closes the WebSocket in `finally`.
 * - **All post-login operations** (`dispatch`, FairPlay `fetchKey`, `bag.xml`,
 *   `ampTokens`, `checkSession`): run directly over `http` (Chrome extension
 *   direct `fetch()` + DNR in browser, or Node `fetch()` in CLI) with zero
 *   Wisp traffic.
 */

import {
  Manager,
  deriveAccountId,
  type DeviceProfileFile,
  type ManagedAccountSummary,
  type StateStore,
  type StoreSessionFile,
} from "amcore-hiro-ts";
import { normalizeImportedDeviceProfile } from "./account-export.ts";
import {
  evaluateSubscriptionStatus,
  provisionAndLogin,
  storefrontCountry,
} from "amcore-hiro-ts/account";
import {
  DirectFetchHttpClient,
  PureTsWispHttpClient,
  type HttpClient,
} from "amcore-hiro-ts/net";
import { IndexedDBStateStore, MemoryStateStore } from "amcore-hiro-ts/store";
import type { FairPlayKeyMaterial } from "./fairplay.ts";
import { PREFETCH_KEY } from "./hls.ts";
import { type Logger, noopLogger } from "./types.ts";

export const DEFAULT_WISP_URL = "wss://wisp.amdl.dev/wisp/";
const PENDING_DEVICE_PREFIX = "pending-devices/";
const TWO_FACTOR_TIMEOUT_MS = 5 * 60 * 1000;

export function normalizeWispUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_WISP_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Wisp relay URL: "${trimmed}"`);
  }
  if (parsed.protocol !== "wss:" && parsed.protocol !== "ws:") {
    throw new Error("Wisp relay URL must start with wss:// or ws://");
  }
  if (!parsed.host) {
    throw new Error(`Invalid Wisp relay URL: "${trimmed}"`);
  }
  return parsed.toString();
}

export interface NativeAccountInfo {
  id: string;
  username?: string;
  country: string;
  storefront: string;
  dsid: string;
  isDefault: boolean;
  subscriptionState?: string;
  subscriptionActive?: boolean | null;
}

export type LoginFlowStatus =
  | "idle"
  | "connecting"
  | "authenticating"
  | "2fa-required"
  | "succeeded"
  | "error";

export interface LoginFlowState {
  status: LoginFlowStatus;
  email?: string;
  stage?: string;
  error?: string;
  account?: NativeAccountInfo;
}

export interface NativeProvider {
  hasAccount(): boolean;
  dispatch(
    adamId: string,
    storefront?: string,
    signal?: AbortSignal,
  ): Promise<{ masterUrl: string; fpsCertUrl: string }>;
  getFairPlayKey(
    adamId: string,
    keyUri: string,
    opts?: {
      storefront?: string;
      certUrl?: string;
      forceRefresh?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<FairPlayKeyMaterial>;
  prepareKeys(
    adamId: string,
    keys: readonly string[],
    opts?: {
      storefront?: string;
      certUrl?: string;
      signal?: AbortSignal;
    },
  ): Promise<Map<string, FairPlayKeyMaterial>>;
  getMediaUserToken(
    storefront?: string,
    signal?: AbortSignal,
  ): Promise<string | null>;
}

export type WispClientFactory = () => {
  connect(wispUrl: string, includeAppleRootCA?: boolean): Promise<void>;
  close(): void;
} & HttpClient;

export interface NativeAccountServiceOptions {
  /** Post-login direct HTTP client (ExtensionDirectHttpClient in browser, direct fetch in Node). */
  http: HttpClient;
  /** Direct CDN fetch client for public assets (FPS cert, etc.). */
  directHttp?: HttpClient;
  /** Persistence backend (defaults to IndexedDBStateStore when available, else MemoryStateStore). */
  stateStore?: StateStore;
  /** Factory for ephemeral login-only Wisp HTTP client (injectable for tests). */
  createWispHttp?: WispClientFactory;
  logger?: Logger;
  onLoginStateChange?: (state: LoginFlowState) => void;
}

interface PendingLogin {
  controller: AbortController;
  resolve2fa?: (code: string) => void;
  reject2fa?: (err: Error) => void;
  twoFactorTimer?: ReturnType<typeof setTimeout>;
}

function summarizeAccount(
  summary: ManagedAccountSummary,
  session?: StoreSessionFile,
): NativeAccountInfo {
  const country = (
    summary.region || storefrontCountry(summary.storefront, "us")
  ).toLowerCase();
  let subscriptionState: string | undefined;
  let subscriptionActive: boolean | null | undefined;
  if (session?.subscriptionStatus || session?.accountFlags) {
    const evalRes = evaluateSubscriptionStatus(
      {
        subscriptionStatus: session.subscriptionStatus,
        accountFlags: session.accountFlags,
      },
      Date.now(),
      "session",
    );
    subscriptionState = evalRes.state;
    subscriptionActive = evalRes.active;
  }
  return {
    id: summary.id,
    username: summary.username,
    country,
    storefront: summary.storefront,
    dsid: summary.dsid,
    isDefault: summary.isDefault,
    subscriptionState,
    subscriptionActive,
  };
}

export class NativeAccountService implements NativeProvider {
  private readonly manager: Manager;
  private readonly stateStore: StateStore;
  private readonly createWispHttp: WispClientFactory;
  private readonly logger: Logger;
  private readonly onLoginStateChange?: (state: LoginFlowState) => void;

  private loginState: LoginFlowState = { status: "idle" };
  private pendingLogin: PendingLogin | null = null;

  private constructor(
    manager: Manager,
    stateStore: StateStore,
    opts: NativeAccountServiceOptions,
  ) {
    this.manager = manager;
    this.stateStore = stateStore;
    this.createWispHttp =
      opts.createWispHttp ?? (() => new PureTsWispHttpClient({ keepAlive: true }));
    this.logger = opts.logger ?? noopLogger;
    this.onLoginStateChange = opts.onLoginStateChange;
  }

  static async open(
    opts: NativeAccountServiceOptions,
  ): Promise<NativeAccountService> {
    const stateStore =
      opts.stateStore ??
      (typeof indexedDB !== "undefined"
        ? new IndexedDBStateStore({ dbName: "amdl-extension-native", storeName: "state" })
        : new MemoryStateStore());
    const directHttp = opts.directHttp ?? new DirectFetchHttpClient();
    const manager = await Manager.open({
      http: opts.http,
      directHttp,
      stateStore,
    });
    return new NativeAccountService(manager, stateStore, opts);
  }

  private setLoginState(next: LoginFlowState): void {
    this.loginState = next;
    this.onLoginStateChange?.(next);
  }

  getLoginState(): LoginFlowState {
    return this.loginState;
  }

  hasAccount(): boolean {
    return this.manager.listAccounts().length > 0;
  }

  listAccounts(): NativeAccountInfo[] {
    return this.manager.listAccounts().map((acc) => {
      let session: StoreSessionFile | undefined;
      try {
        session = this.manager.client(acc.id).session;
      } catch {
        // ignore
      }
      return summarizeAccount(acc, session);
    });
  }

  /**
   * Picks the best signed-in account for a given catalog storefront country
   * (e.g. "jp", "cn", "us"): prefers an account whose region/storefront matches,
   * otherwise falls back to the default account.
   */
  selectSelectorForStorefront(storefront?: string): string {
    const accounts = this.listAccounts();
    if (accounts.length === 0) return "";
    const target = storefront?.trim().toLowerCase();
    if (target) {
      // Prefer the default account if it already matches the storefront.
      const def = accounts.find((a) => a.isDefault);
      if (def && def.country === target) return def.id;
      const match = accounts.find((a) => a.country === target);
      if (match) return match.id;
    }
    return "";
  }

  async dispatch(
    adamId: string,
    storefront?: string,
    signal?: AbortSignal,
  ): Promise<{ masterUrl: string; fpsCertUrl: string }> {
    const selector = this.selectSelectorForStorefront(storefront);
    const res = await this.manager.dispatch(adamId, { selector, signal });
    return { masterUrl: res.masterUrl, fpsCertUrl: res.fpsCertUrl };
  }

  async getFairPlayKey(
    adamId: string,
    keyUri: string,
    opts?: {
      storefront?: string;
      certUrl?: string;
      forceRefresh?: boolean;
      signal?: AbortSignal;
    },
  ): Promise<FairPlayKeyMaterial> {
    const selector = this.selectSelectorForStorefront(opts?.storefront);
    const reqAdamId = keyUri === PREFETCH_KEY ? "0" : adamId;
    try {
      const fpKey = await this.manager.key(reqAdamId, keyUri, {
        selector,
        certUrl: opts?.certUrl,
        forceRefresh: opts?.forceRefresh,
        signal: opts?.signal,
      });
      return { key: fpKey.key, iv: fpKey.iv };
    } catch (err) {
      if (reqAdamId === "0" && adamId && adamId !== "0" && !opts?.signal?.aborted) {
        const fpKey = await this.manager.key(adamId, keyUri, {
          selector,
          certUrl: opts?.certUrl,
          forceRefresh: opts?.forceRefresh,
          signal: opts?.signal,
        });
        return { key: fpKey.key, iv: fpKey.iv };
      }
      throw err;
    }
  }

  async prepareKeys(
    adamId: string,
    keys: readonly string[],
    opts?: {
      storefront?: string;
      certUrl?: string;
      signal?: AbortSignal;
    },
  ): Promise<Map<string, FairPlayKeyMaterial>> {
    const unique = Array.from(new Set(keys.filter(Boolean)));
    const result = new Map<string, FairPlayKeyMaterial>();
    const settled = await Promise.allSettled(
      unique.map(async (k) => {
        const mat = await this.getFairPlayKey(adamId, k, opts);
        result.set(k, mat);
      }),
    );
    const errors = settled
      .filter((r): r is PromiseRejectedResult => r.status === "rejected")
      .map((r) => String(r.reason));
    if (errors.length > 0 && result.size === 0) {
      throw new Error(errors.join("; "));
    }
    return result;
  }

  async getMediaUserToken(
    storefront?: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    if (!this.hasAccount()) return null;
    try {
      const selector = this.selectSelectorForStorefront(storefront);
      const tok = await this.manager.mediaUserToken({ selector, signal });
      return tok.trim() || null;
    } catch (err) {
      this.logger.warn("native mediaUserToken exchange failed", {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  private async loadPendingDevice(email: string): Promise<DeviceProfileFile | null> {
    const key = `${PENDING_DEVICE_PREFIX}${deriveAccountId(email)}.json`;
    const raw = await this.stateStore.get(key);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as DeviceProfileFile;
      return parsed?.guid && parsed?.state?.secondary ? parsed : null;
    } catch {
      return null;
    }
  }

  private async savePendingDevice(
    email: string,
    device: DeviceProfileFile,
  ): Promise<void> {
    const key = `${PENDING_DEVICE_PREFIX}${deriveAccountId(email)}.json`;
    await this.stateStore.set(key, JSON.stringify(device));
  }

  private async clearPendingDevice(email: string): Promise<void> {
    const key = `${PENDING_DEVICE_PREFIX}${deriveAccountId(email)}.json`;
    await this.stateStore.delete(key).catch(() => {});
  }

  cancelLogin(): void {
    const pending = this.pendingLogin;
    if (!pending) {
      if (this.loginState.status !== "idle") {
        this.setLoginState({ status: "idle" });
      }
      return;
    }
    if (pending.twoFactorTimer !== undefined) {
      clearTimeout(pending.twoFactorTimer);
    }
    pending.reject2fa?.(new Error("Sign-in cancelled"));
    pending.controller.abort(new Error("Sign-in cancelled"));
    this.pendingLogin = null;
    this.setLoginState({ status: "idle" });
  }

  submitTwoFactorCode(rawCode: string): { ok: boolean; error?: string } {
    const clean = rawCode.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(clean)) {
      return { ok: false, error: "Enter a valid 6-digit verification code." };
    }
    const pending = this.pendingLogin;
    if (!pending?.resolve2fa) {
      return { ok: false, error: "No sign-in is waiting for a verification code." };
    }
    if (pending.twoFactorTimer !== undefined) {
      clearTimeout(pending.twoFactorTimer);
      pending.twoFactorTimer = undefined;
    }
    const resolve = pending.resolve2fa;
    pending.resolve2fa = undefined;
    pending.reject2fa = undefined;
    this.setLoginState({
      status: "authenticating",
      email: this.loginState.email,
      stage: "Verifying 2FA code",
    });
    resolve(clean);
    return { ok: true };
  }

  /**
   * Starts an Apple ID sign-in flow using an ephemeral Wisp v1 relay connection.
   * The Wisp socket is ALWAYS closed in `finally` as soon as login finishes,
   * fails, or is cancelled — never kept open for downloads.
   */
  startLogin(args: {
    email: string;
    password: string;
    wispUrl?: string;
    twoFactorCode?: string;
  }): Promise<LoginFlowState> {
    const email = args.email.trim();
    const password = args.password;
    if (!email || !password) {
      const errState: LoginFlowState = {
        status: "error",
        email,
        error: "Apple ID email and password are required.",
      };
      this.setLoginState(errState);
      return Promise.resolve(errState);
    }

    let normalizedWisp: string;
    try {
      normalizedWisp = normalizeWispUrl(args.wispUrl ?? "");
    } catch (err) {
      const errState: LoginFlowState = {
        status: "error",
        email,
        error: err instanceof Error ? err.message : String(err),
      };
      this.setLoginState(errState);
      return Promise.resolve(errState);
    }

    this.cancelLogin();
    const controller = new AbortController();
    const pending: PendingLogin = { controller };
    this.pendingLogin = pending;

    this.setLoginState({
      status: "connecting",
      email,
      stage: "Connecting to login relay",
    });

    const wispHttp = this.createWispHttp();

    return (async (): Promise<LoginFlowState> => {
      let hasImportedAccount = false;
      let pendingDeviceSave: Promise<void> = Promise.resolve();
      let reachedTwoFactor = false;
      try {
        await wispHttp.connect(normalizedWisp, true);
        if (controller.signal.aborted) {
          throw new Error("Sign-in cancelled");
        }

        // Reuse an existing provisioned device for this email (account or prior
        // SP challenge before 2FA) so retries never consume an extra device slot.
        let existingDevice: DeviceProfileFile | null = null;
        try {
          existingDevice = this.manager.exportAccount(email).device;
          hasImportedAccount = true;
        } catch {
          existingDevice = await this.loadPendingDevice(email);
        }

        this.setLoginState({
          status: "authenticating",
          email,
          stage: "Authenticating with Apple",
        });

        const { device, session } = await provisionAndLogin(
          wispHttp,
          email,
          password,
          {
            existingDevice,
            twoFactorCode: args.twoFactorCode,
            signal: controller.signal,
            onDeviceReady: (provisioned) => {
              pendingDeviceSave = this.savePendingDevice(email, provisioned);
            },
            onStage: (stage) => {
              if (controller.signal.aborted) return;
              this.setLoginState({
                status: "authenticating",
                email,
                stage,
              });
            },
            onTwoFactorRequired: () => {
              if (controller.signal.aborted) {
                return Promise.reject(new Error("Sign-in cancelled"));
              }
              reachedTwoFactor = true;
              return new Promise<string>((resolve, reject) => {
                pending.resolve2fa = resolve;
                pending.reject2fa = reject;
                pending.twoFactorTimer = setTimeout(() => {
                  pending.resolve2fa = undefined;
                  pending.reject2fa = undefined;
                  reject(new Error("Two-factor authentication timed out"));
                }, TWO_FACTOR_TIMEOUT_MS);
                this.setLoginState({
                  status: "2fa-required",
                  email,
                  stage: "Enter 6-digit verification code",
                });
              });
            },
          },
        );

        await pendingDeviceSave.catch(() => {});
        const country = storefrontCountry(session.storefront, "us");
        const imported = await this.manager.importAccount({
          device,
          session,
          username: email,
          region: country,
          setDefault: true,
        });
        await this.clearPendingDevice(email);
        const info = summarizeAccount(imported, session);
        const doneState: LoginFlowState = {
          status: "succeeded",
          email,
          account: info,
        };
        this.setLoginState(doneState);
        return doneState;
      } catch (err) {
        if (controller.signal.aborted) {
          const idleState: LoginFlowState = { status: "idle" };
          this.setLoginState(idleState);
          return idleState;
        }
        const msg = err instanceof Error ? err.message : String(err);
        // Clear any unconfirmed provisional device if sign-in failed before 2FA
        // or Apple explicitly rejected the device/clock state (AMD-Action::SM/RP
        // or -29004), so retries re-provision cleanly instead of staying pinned.
        if (
          !hasImportedAccount &&
          (!reachedTwoFactor || /AMD-Action::(?:SM|RP)|-29004/.test(msg))
        ) {
          await pendingDeviceSave.catch(() => {});
          await this.clearPendingDevice(email);
        }
        this.logger.warn("native sign-in failed", { error: msg });
        const errState: LoginFlowState = {
          status: "error",
          email,
          error: msg,
        };
        this.setLoginState(errState);
        return errState;
      } finally {
        // Always close the ephemeral Wisp relay socket right after sign-in!
        wispHttp.close();
        if (pending.twoFactorTimer !== undefined) {
          clearTimeout(pending.twoFactorTimer);
        }
        if (this.pendingLogin === pending) {
          this.pendingLogin = null;
        }
      }
    })();
  }

  async importAccountBundle(input: {
    device: DeviceProfileFile;
    session: StoreSessionFile;
    username?: string;
    region?: string;
    setDefault?: boolean;
  }): Promise<NativeAccountInfo> {
    if (!input.device?.guid || !input.device?.state?.profile_data) {
      throw new Error("Invalid device.json: missing guid or ADI state");
    }
    if (!input.session?.dsid || !input.session?.passwordToken) {
      throw new Error("Invalid session.json: missing dsid or passwordToken");
    }
    const country = (
      input.region ||
      storefrontCountry(input.session.storefront || input.device.storefront, "us")
    ).toLowerCase();
    const normalizedDevice = normalizeImportedDeviceProfile(input.device);
    const summary = await this.manager.importAccount({
      device: normalizedDevice,
      session: input.session,
      username: input.username,
      region: country,
      setDefault: input.setDefault ?? true,
    });
    return summarizeAccount(summary, input.session);
  }

  exportAccountBundle(selector = ""): {
    device: DeviceProfileFile;
    session: StoreSessionFile;
  } {
    return this.manager.exportAccount(selector);
  }

  async setDefaultAccount(selector: string): Promise<NativeAccountInfo[]> {
    await this.manager.setDefaultAccount(selector);
    return this.listAccounts();
  }

  async removeAccount(selector: string): Promise<NativeAccountInfo[]> {
    await this.manager.removeAccount(selector);
    return this.listAccounts();
  }

  async checkAccountSession(selector = ""): Promise<{
    valid: boolean;
    state: string;
    active: boolean | null;
    reason?: string;
  }> {
    const res = await this.manager.checkSession(selector);
    return {
      valid: res.valid,
      state: res.subscription.state,
      active: res.subscription.active,
      reason: res.reason ?? res.subscription.reason,
    };
  }
}
