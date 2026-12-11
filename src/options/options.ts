import type { DeviceProfileFile, StoreSessionFile } from "amcore-hiro-ts";
import { formatDownloadPath } from "../core/naming.ts";
import {
  DEFAULT_WISP_URL,
  type LoginFlowState,
  type NativeAccountInfo,
  normalizeWispUrl,
} from "../core/native-service.ts";
import type {
  Codec,
  CoverFormat,
  LyricsExtra,
  LyricsTiming,
} from "../core/types.ts";
import { applyI18n, t } from "../shared/i18n.ts";
import type {
  NativeCheckAccountResponse,
  NativeExportAccountResponse,
  NativeStatusResponse,
} from "../shared/messages.ts";
import {
  DEFAULT_SETTINGS,
  type ExtensionSettings,
  loadSettings,
  saveSettings,
} from "../shared/settings.ts";

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;

const form = $<HTMLFormElement>("settings-form");
const accountSummaryEl = $<HTMLSpanElement>("account-summary");
const accountsListEl = $<HTMLDivElement>("accounts-list");
const signinPanelEl = $<HTMLDivElement>("signin-panel");
const emailEl = $<HTMLInputElement>("apple-email");
const passwordEl = $<HTMLInputElement>("apple-password");
const togglePasswordBtn = $<HTMLButtonElement>("toggle-password");
const tfaRowEl = $<HTMLDivElement>("tfa-row");
const tfaInputEl = $<HTMLInputElement>("apple-2fa");
const submit2faBtn = $<HTMLButtonElement>("submit-2fa-btn");
const cancelLoginBtn = $<HTMLButtonElement>("cancel-login-btn");
const signinBtn = $<HTMLButtonElement>("signin-btn");
const closeSigninBtn = $<HTMLButtonElement>("close-signin-btn");
const loginStatusEl = $<HTMLSpanElement>("login-status");
const toggleAddAccountBtn = $<HTMLButtonElement>("toggle-add-account");
const importSessionBtn = $<HTMLButtonElement>("import-session-btn");
const importFilesEl = $<HTMLInputElement>("import-files");
const toggleRelayBtn = $<HTMLButtonElement>("toggle-relay-btn");
const relayPanelEl = $<HTMLDivElement>("relay-panel");
const wispUrlEl = $<HTMLInputElement>("wisp-url");

const codecEl = $<HTMLSelectElement>("codec");
const codecHintEl = $<HTMLParagraphElement>("codec-hint");
const languageEl = $<HTMLInputElement>("language");
const maxRateEl = $<HTMLSelectElement>("max-sample-rate");
const maxDepthEl = $<HTMLSelectElement>("max-bit-depth");
const fallbackEl = $<HTMLInputElement>("fallback");
const embedLyricsEl = $<HTMLInputElement>("embed-lyrics");
const lyricsTimingEl = $<HTMLSelectElement>("lyrics-timing");
const lyricsTransEl = $<HTMLInputElement>("lyrics-translation");
const lyricsPronEl = $<HTMLInputElement>("lyrics-pronunciation");
const embedCoverEl = $<HTMLInputElement>("embed-cover");
const coverSizeEl = $<HTMLSelectElement>("cover-size");
const coverFormatEl = $<HTMLSelectElement>("cover-format");
const filenameTemplateEl = $<HTMLInputElement>("filename-template");
const templatePreviewEl = $<HTMLParagraphElement>("template-preview");
const playlistFilenameTemplateEl = $<HTMLInputElement>(
  "playlist-filename-template",
);
const playlistTemplatePreviewEl = $<HTMLParagraphElement>(
  "playlist-template-preview",
);
const concurrencyEl = $<HTMLInputElement>("concurrency");
const saveAsEl = $<HTMLInputElement>("save-as");
const resetBtn = $<HTMLButtonElement>("reset-btn");
const saveToastEl = $<HTMLSpanElement>("save-toast");

let accounts: NativeAccountInfo[] = [];
let loginState: LoginFlowState = { status: "idle" };
let addingAccount = false;
const checkResults = new Map<string, { text: string; ok: boolean }>();

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function hasSignedInAccount(): boolean {
  return accounts.length > 0;
}

function syncDisabledStates(): void {
  const signedIn = hasSignedInAccount();
  codecEl.disabled = !signedIn;
  maxRateEl.disabled = !signedIn || codecEl.value !== "alac";
  maxDepthEl.disabled = !signedIn || codecEl.value !== "alac";
  fallbackEl.disabled = !signedIn;
  codecHintEl.textContent = signedIn
    ? t("optCodecHintSignedIn")
    : t("optCodecHintZeroConfig");

  lyricsTimingEl.disabled = !embedLyricsEl.checked;
  lyricsTransEl.disabled = !embedLyricsEl.checked;
  lyricsPronEl.disabled = !embedLyricsEl.checked;
  coverSizeEl.disabled = !embedCoverEl.checked;
  coverFormatEl.disabled = !embedCoverEl.checked;
}

function updateTemplatePreview(): void {
  const effectiveCodec = hasSignedInAccount() ? codecEl.value : "aac-lc";
  const preview = formatDownloadPath(filenameTemplateEl.value, {
    albumArtist: "ReoNa",
    artist: "ReoNa",
    album: "月姫 -A piece of blue glass moon- THEME SONG E.P.",
    title: "生命線",
    songNumber: 1,
    trackNumber: 1,
    discNumber: 1,
    codec: effectiveCodec,
  });
  templatePreviewEl.textContent = t("optPreview", preview);

  const playlistPreview = formatDownloadPath(playlistFilenameTemplateEl.value, {
    albumArtist: "ReoNa",
    artist: "ReoNa",
    album: "月姫 -A piece of blue glass moon- THEME SONG E.P.",
    title: "生命線",
    songNumber: 1,
    trackNumber: 1,
    discNumber: 1,
    codec: effectiveCodec,
    playlistName: "Favourite Songs",
    playlistIndex: 3,
  });
  playlistTemplatePreviewEl.textContent = t("optPreview", playlistPreview);
}

function renderAccounts(): void {
  const signedIn = hasSignedInAccount();

  if (signedIn) {
    const regions = Array.from(
      new Set(accounts.map((a) => a.country.toUpperCase())),
    ).join(", ");
    accountSummaryEl.textContent = t("optAccountSignedIn", regions);
    accountSummaryEl.className = "head-status ok";
  } else {
    accountSummaryEl.textContent = t("optAccountSignedOut");
    accountSummaryEl.className = "head-status";
  }

  accountsListEl.hidden = !signedIn;
  accountsListEl.innerHTML = "";

  for (const acc of accounts) {
    const row = document.createElement("div");
    row.className = "account-row";
    const displayName = acc.username || `DSID ${acc.dsid}`;
    const check = checkResults.get(acc.id);
    const checkHtml = check
      ? `<span class="account-check ${check.ok ? "ok" : "err"}">${escapeHtml(check.text)}</span>`
      : "";

    row.innerHTML = `
      <div class="account-meta">
        <span class="account-name">${escapeHtml(displayName)}</span>
        <span class="account-region">${escapeHtml(acc.country.toUpperCase())}</span>
        ${acc.isDefault ? `<span class="account-default">${escapeHtml(t("optDefaultAccount"))}</span>` : ""}
        ${checkHtml}
      </div>
      <div class="account-actions">
        ${!acc.isDefault ? `<button type="button" class="link-btn" data-acc-act="default" data-id="${escapeHtml(acc.id)}">${escapeHtml(t("optSetDefault"))}</button>` : ""}
        <button type="button" class="link-btn" data-acc-act="check" data-id="${escapeHtml(acc.id)}">${escapeHtml(t("optCheckSession"))}</button>
        <button type="button" class="link-btn" data-acc-act="export" data-id="${escapeHtml(acc.id)}">${escapeHtml(t("optExportSession"))}</button>
        <button type="button" class="link-btn danger" data-acc-act="logout" data-id="${escapeHtml(acc.id)}">${escapeHtml(t("optSignOut"))}</button>
      </div>
    `;
    accountsListEl.appendChild(row);
  }

  const inProgress =
    loginState.status === "connecting" ||
    loginState.status === "authenticating" ||
    loginState.status === "2fa-required";
  const showSignin = !signedIn || addingAccount || inProgress;
  signinPanelEl.hidden = !showSignin;
  toggleAddAccountBtn.hidden = !signedIn || showSignin;
  closeSigninBtn.hidden = !signedIn || inProgress;

  syncDisabledStates();
  updateTemplatePreview();
}

function renderLoginState(): void {
  const st = loginState;
  const busy = st.status === "connecting" || st.status === "authenticating";
  const awaiting2fa = st.status === "2fa-required";

  emailEl.disabled = busy || awaiting2fa;
  passwordEl.disabled = busy || awaiting2fa;
  signinBtn.disabled = busy || awaiting2fa;
  signinBtn.hidden = awaiting2fa;
  tfaRowEl.hidden = !awaiting2fa;
  submit2faBtn.disabled = !awaiting2fa;

  if (st.email && !emailEl.value) {
    emailEl.value = st.email;
  }

  if (st.status === "idle") {
    loginStatusEl.textContent = "";
    loginStatusEl.className = "status-inline";
  } else if (st.status === "connecting" || st.status === "authenticating") {
    loginStatusEl.textContent = st.stage || t("optSigningIn");
    loginStatusEl.className = "status-inline";
  } else if (st.status === "2fa-required") {
    loginStatusEl.textContent = t("optTwoFactorHint");
    loginStatusEl.className = "status-inline";
    tfaInputEl.focus();
  } else if (st.status === "succeeded") {
    passwordEl.value = "";
    tfaInputEl.value = "";
    addingAccount = false;
    loginStatusEl.textContent = t("optSignInSuccess");
    loginStatusEl.className = "status-inline ok";
  } else if (st.status === "error") {
    loginStatusEl.textContent = st.error || t("optUnknownError");
    loginStatusEl.className = "status-inline err";
  }

  renderAccounts();
}

function populateForm(s: ExtensionSettings): void {
  wispUrlEl.value = s.wispUrl;
  if (s.wispUrl) {
    relayPanelEl.hidden = false;
  }
  codecEl.value = s.codec;
  languageEl.value = s.language;
  maxRateEl.value = String(s.maxSampleRate);
  maxDepthEl.value = String(s.maxBitDepth);
  fallbackEl.checked = s.fallbackOnCodecNotFound;
  embedLyricsEl.checked = s.embedLyrics;
  lyricsTimingEl.value = s.lyricsTiming;
  lyricsTransEl.checked = s.lyricsExtras.includes("translation");
  lyricsPronEl.checked = s.lyricsExtras.includes("pronunciation");
  embedCoverEl.checked = s.embedCover;
  coverSizeEl.value = s.coverSize;
  coverFormatEl.value = s.coverFormat;
  filenameTemplateEl.value = s.filenameTemplate;
  playlistFilenameTemplateEl.value = s.playlistFilenameTemplate;
  concurrencyEl.value = String(s.concurrency);
  saveAsEl.checked = s.saveAs;
  syncDisabledStates();
  updateTemplatePreview();
}

function readForm(): ExtensionSettings {
  const extras: LyricsExtra[] = [];
  if (lyricsTransEl.checked) extras.push("translation");
  if (lyricsPronEl.checked) extras.push("pronunciation");
  const rawWisp = wispUrlEl.value.trim();
  let cleanWisp = "";
  if (rawWisp && rawWisp !== DEFAULT_WISP_URL) {
    cleanWisp = normalizeWispUrl(rawWisp);
  }
  return {
    schemaVersion: 2,
    wispUrl: cleanWisp,
    codec: codecEl.value as Codec,
    maxSampleRate: Number.parseInt(maxRateEl.value, 10) || 192000,
    maxBitDepth: Number.parseInt(maxDepthEl.value, 10) || 24,
    fallbackOnCodecNotFound: fallbackEl.checked,
    embedLyrics: embedLyricsEl.checked,
    lyricsTiming: lyricsTimingEl.value as LyricsTiming,
    lyricsExtras: extras,
    embedCover: embedCoverEl.checked,
    coverSize: coverSizeEl.value,
    coverFormat: coverFormatEl.value as CoverFormat,
    filenameTemplate: filenameTemplateEl.value.trim(),
    playlistFilenameTemplate: playlistFilenameTemplateEl.value.trim(),
    concurrency: Number.parseInt(concurrencyEl.value, 10) || 4,
    saveAs: saveAsEl.checked,
    language: languageEl.value.trim(),
  };
}

function showToast(msg: string, isErr = false): void {
  saveToastEl.textContent = msg;
  saveToastEl.className = isErr ? "toast err" : "toast";
  setTimeout(() => {
    if (saveToastEl.textContent === msg) saveToastEl.textContent = "";
  }, 3500);
}

togglePasswordBtn.addEventListener("click", () => {
  const masked = passwordEl.type === "password";
  passwordEl.type = masked ? "text" : "password";
  const label = masked ? t("optHide") : t("optShow");
  togglePasswordBtn.setAttribute("aria-label", label);
  togglePasswordBtn.title = label;
});

toggleAddAccountBtn.addEventListener("click", () => {
  addingAccount = true;
  emailEl.value = "";
  passwordEl.value = "";
  tfaInputEl.value = "";
  loginState = { status: "idle" };
  renderLoginState();
  emailEl.focus();
});

closeSigninBtn.addEventListener("click", () => {
  addingAccount = false;
  loginState = { status: "idle" };
  renderLoginState();
});

toggleRelayBtn.addEventListener("click", () => {
  relayPanelEl.hidden = !relayPanelEl.hidden;
  if (!relayPanelEl.hidden) {
    wispUrlEl.focus();
  }
});

signinBtn.addEventListener("click", () => {
  void (async () => {
    const email = emailEl.value.trim();
    const password = passwordEl.value;
    if (!email || !password) {
      loginState = { status: "error", error: t("optEnterCredentials") };
      renderLoginState();
      return;
    }
    let wispUrl: string | undefined;
    const rawWisp = wispUrlEl.value.trim();
    if (rawWisp) {
      try {
        wispUrl = normalizeWispUrl(rawWisp);
      } catch (err) {
        loginState = {
          status: "error",
          error: err instanceof Error ? err.message : t("optInvalidWispUrl"),
        };
        renderLoginState();
        return;
      }
    }
    const resp = (await chrome.runtime.sendMessage({
      type: "native-login",
      email,
      password,
      wispUrl,
    })) as NativeStatusResponse;
    if (resp?.ok) {
      accounts = resp.accounts ?? accounts;
      loginState = resp.loginState;
    } else {
      loginState = {
        status: "error",
        error: resp?.error || t("optUnknownError"),
      };
    }
    renderLoginState();
  })();
});

submit2faBtn.addEventListener("click", () => {
  void (async () => {
    const code = tfaInputEl.value.trim();
    const resp = (await chrome.runtime.sendMessage({
      type: "native-login-2fa",
      code,
    })) as NativeStatusResponse;
    if (!resp?.ok && resp?.error) {
      loginStatusEl.textContent = resp.error;
      loginStatusEl.className = "status-inline err";
    } else if (resp?.loginState) {
      loginState = resp.loginState;
      renderLoginState();
    }
  })();
});

tfaInputEl.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    submit2faBtn.click();
  }
});

passwordEl.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    signinBtn.click();
  }
});

cancelLoginBtn.addEventListener("click", () => {
  void chrome.runtime
    .sendMessage({ type: "native-login-cancel" })
    .then((resp: NativeStatusResponse) => {
      if (resp?.ok) {
        accounts = resp.accounts ?? accounts;
        loginState = resp.loginState;
      } else {
        loginState = { status: "idle" };
      }
      renderLoginState();
    });
});

accountsListEl.addEventListener("click", (ev) => {
  const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>(
    "button[data-acc-act]",
  );
  if (!btn) return;
  const act = btn.dataset.accAct;
  const id = btn.dataset.id;
  if (!act || !id) return;

  if (act === "default") {
    void chrome.runtime
      .sendMessage({ type: "native-set-default", selector: id })
      .then((resp: NativeStatusResponse) => {
        if (resp?.ok) {
          accounts = resp.accounts;
          renderAccounts();
        }
      });
  } else if (act === "logout") {
    void chrome.runtime
      .sendMessage({ type: "native-logout", selector: id })
      .then((resp: NativeStatusResponse) => {
        if (resp?.ok) {
          accounts = resp.accounts;
          checkResults.delete(id);
          renderAccounts();
        }
      });
  } else if (act === "check") {
    checkResults.set(id, { text: t("optChecking"), ok: true });
    renderAccounts();
    void chrome.runtime
      .sendMessage({ type: "native-check-account", selector: id })
      .then((resp: NativeCheckAccountResponse) => {
        if (resp?.ok && resp.valid) {
          const text =
            resp.active === true
              ? t("optSessionActive")
              : resp.active === false
                ? t("optSessionNoSub")
                : t("optSessionValid");
          checkResults.set(id, { text, ok: resp.active !== false });
        } else {
          checkResults.set(id, {
            text: resp?.reason || resp?.error || t("optSessionExpired"),
            ok: false,
          });
        }
        renderAccounts();
      });
  } else if (act === "export") {
    void chrome.runtime
      .sendMessage({ type: "native-export-account", selector: id })
      .then((resp: NativeExportAccountResponse) => {
        if (!resp?.ok || !resp.device || !resp.session) {
          showToast(resp?.error || t("optUnknownError"), true);
          return;
        }
        const acc = accounts.find((a) => a.id === id);
        const payload = JSON.stringify(
          {
            username: acc?.username,
            device: resp.device,
            session: resp.session,
          },
          null,
          2,
        );
        const blob = new Blob([payload], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `amdl-account-${acc?.country || "session"}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      });
  }
});

importSessionBtn.addEventListener("click", () => {
  importFilesEl.value = "";
  importFilesEl.click();
});

importFilesEl.addEventListener("change", () => {
  const files = Array.from(importFilesEl.files ?? []);
  if (files.length === 0) return;

  void (async () => {
    try {
      let device: DeviceProfileFile | undefined;
      let session: StoreSessionFile | undefined;
      let username: string | undefined;

      for (const file of files) {
        const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
        if (parsed.device && parsed.session) {
          device = parsed.device as DeviceProfileFile;
          session = parsed.session as StoreSessionFile;
          if (typeof parsed.username === "string") username = parsed.username;
        } else if (parsed.state && parsed.guid) {
          device = parsed as unknown as DeviceProfileFile;
        } else if (parsed.dsid && parsed.passwordToken) {
          session = parsed as unknown as StoreSessionFile;
        }
      }

      if (!device || !session) {
        showToast(t("optImportHint"), true);
        return;
      }

      const resp = (await chrome.runtime.sendMessage({
        type: "native-import-account",
        device,
        session,
        username,
      })) as NativeStatusResponse;

      if (resp?.ok) {
        accounts = resp.accounts;
        addingAccount = false;
        loginState = { status: "idle" };
        renderLoginState();
        showToast(t("optImportSuccess"));
      } else {
        showToast(resp?.error || t("optUnknownError"), true);
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("optImportHint"),
        true,
      );
    }
  })();
});

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  void (async () => {
    let settings: ExtensionSettings;
    try {
      settings = readForm();
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : t("optInvalidWispUrl"),
        true,
      );
      return;
    }
    const saved = await saveSettings(settings);
    populateForm(saved);
    await chrome.runtime
      .sendMessage({ type: "settings-updated", settings: saved })
      .catch(() => {});
    showToast(t("optSaved"));
  })();
});

resetBtn.addEventListener("click", () => {
  void (async () => {
    const saved = await saveSettings(DEFAULT_SETTINGS);
    populateForm(saved);
    await chrome.runtime
      .sendMessage({ type: "settings-updated", settings: saved })
      .catch(() => {});
    showToast(t("optDefaultsRestored"));
  })();
});

for (const el of [
  codecEl,
  embedLyricsEl,
  embedCoverEl,
  filenameTemplateEl,
  playlistFilenameTemplateEl,
]) {
  el.addEventListener("input", () => {
    syncDisabledStates();
    updateTemplatePreview();
  });
  el.addEventListener("change", () => {
    syncDisabledStates();
    updateTemplatePreview();
  });
}

chrome.runtime.onMessage.addListener((msg: unknown) => {
  if (!msg || typeof msg !== "object") return false;
  const m = msg as {
    type?: string;
    state?: LoginFlowState;
    accounts?: NativeAccountInfo[];
  };
  if (m.type === "login-state-update") {
    if (m.accounts) accounts = m.accounts;
    if (m.state) loginState = m.state;
    renderLoginState();
  }
  return false;
});

applyI18n();
void Promise.all([
  loadSettings(),
  chrome.runtime
    .sendMessage({ type: "get-native-status" })
    .catch(() => ({ ok: false, accounts: [], loginState: { status: "idle" } })) as Promise<NativeStatusResponse>,
]).then(([settings, status]) => {
  if (status?.ok) {
    accounts = status.accounts ?? [];
    loginState = status.loginState ?? { status: "idle" };
  }
  populateForm(settings);
  renderLoginState();
});
