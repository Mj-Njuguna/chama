import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import { loadConfig } from '../../config';

/** Downloaded PDFs are named with this prefix in the app's cache, so they can all be wiped. */
const PREFIX = 'chama-';

export type ShareOutcome = 'shared' | 'unavailable' | 'failed';

/** Downloads a PDF behind a short-lived link and opens the system share sheet. Injectable. */
export interface PdfSharer {
  share(downloadUrl: string, fileName: string, dialogTitle: string): Promise<ShareOutcome>;
  /** Delete every downloaded PDF (sign-out, session end; D-M4-10). */
  clear(): void;
}

function downloadedPdfs(): File[] {
  try {
    return new Directory(Paths.cache)
      .list()
      .filter((item): item is File => item instanceof File && item.name.startsWith(PREFIX));
  } catch {
    return [];
  }
}

function clearDownloaded(): void {
  for (const file of downloadedPdfs()) {
    try {
      file.delete();
    } catch {
      // best effort: the cache is the OS's to clean too
    }
  }
}

/**
 * expo-file-system + expo-sharing. The link is relative to the API and is the only credential
 * (valid 10 minutes); it is never logged or kept. Older PDFs are deleted before each download, so
 * at most one sits in the cache, and all of them on sign-out.
 */
export const systemPdfSharer: PdfSharer = {
  async share(downloadUrl, fileName, dialogTitle) {
    const config = loadConfig();
    if (!config.ok || !(await Sharing.isAvailableAsync())) return 'unavailable';
    clearDownloaded();
    try {
      const file = await File.downloadFileAsync(
        `${config.config.apiBaseUrl}${downloadUrl}`,
        new File(Paths.cache, `${PREFIX}${fileName}`),
        { idempotent: true },
      );
      await Sharing.shareAsync(file.uri, { mimeType: 'application/pdf', dialogTitle });
      return 'shared';
    } catch {
      return 'failed';
    }
  },
  clear: clearDownloaded,
};
