export interface DownloadFilenameSuggestion {
  filename: string;
  conflictAction: chrome.downloads.FilenameConflictAction;
}

export interface DownloadFilenameItem {
  id: number;
  url: string;
  byExtensionId?: string;
}

/**
 * Returns true when a Chrome DownloadItem belongs to this extension: either
 * initiated via `chrome.downloads.download` (`byExtensionId === ownExtensionId`)
 * or triggered via an `<a download>` anchor from this extension's own
 * `blob:chrome-extension://<ownExtensionId>/` origin (where `byExtensionId` is
 * omitted by Chromium).
 */
export function isOwnDownloadItem(
  item: DownloadFilenameItem,
  ownExtensionId: string,
): boolean {
  if (!ownExtensionId) return false;
  if (item.byExtensionId === ownExtensionId) return true;
  if (
    !item.byExtensionId &&
    typeof item.url === "string" &&
    item.url.startsWith(`blob:chrome-extension://${ownExtensionId}/`)
  ) {
    return true;
  }
  return false;
}

/**
 * Tracks pending extension-initiated blob downloads so `chrome.downloads.onDeterminingFilename`
 * can assert the intended relative path & `.m4a` extension even when another installed
 * extension registers an `onDeterminingFilename` listener (Chromium bug 40706258 / 40146766).
 */
export class DownloadFilenameRegistry {
  private readonly byUrl = new Map<string, DownloadFilenameSuggestion>();
  private readonly byId = new Map<
    number,
    { url: string; suggestion: DownloadFilenameSuggestion }
  >();

  registerPending(
    blobUrl: string,
    filename: string,
    conflictAction: chrome.downloads.FilenameConflictAction = "uniquify",
  ): void {
    const cleanFilename = filename.trim();
    if (!blobUrl || !cleanFilename) return;
    this.byUrl.set(blobUrl, { filename: cleanFilename, conflictAction });
  }

  hasPendingUrl(blobUrl: string): boolean {
    return this.byUrl.has(blobUrl);
  }

  bindDownloadId(blobUrl: string, downloadId: number): void {
    const suggestion = this.byUrl.get(blobUrl);
    if (!suggestion) return;
    this.byId.set(downloadId, { url: blobUrl, suggestion });
  }

  releaseUrl(blobUrl: string): void {
    this.byUrl.delete(blobUrl);
    for (const [id, entry] of this.byId) {
      if (entry.url === blobUrl) {
        this.byId.delete(id);
      }
    }
  }

  releaseDownloadId(downloadId: number): void {
    const entry = this.byId.get(downloadId);
    if (!entry) return;
    this.byId.delete(downloadId);
    this.byUrl.delete(entry.url);
  }

  resolveSuggestion(
    item: DownloadFilenameItem,
    ownExtensionId: string,
  ): DownloadFilenameSuggestion | null {
    if (!isOwnDownloadItem(item, ownExtensionId)) {
      return null;
    }
    const byIdEntry = this.byId.get(item.id);
    if (byIdEntry) {
      return { ...byIdEntry.suggestion };
    }
    const byUrlEntry = this.byUrl.get(item.url);
    if (byUrlEntry) {
      this.byId.set(item.id, { url: item.url, suggestion: byUrlEntry });
      return { ...byUrlEntry };
    }
    return null;
  }

  get size(): number {
    return this.byUrl.size;
  }
}
