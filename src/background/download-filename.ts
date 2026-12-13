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
    if (!ownExtensionId || item.byExtensionId !== ownExtensionId) {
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
