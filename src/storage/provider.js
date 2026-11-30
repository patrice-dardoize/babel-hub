import { matchesExpectedEmail } from '../auth/auth.js';
import { APP_CONFIG } from '../config.js';
import {
  connectGoogle,
  disconnectGoogle,
  ensureGoogleToken,
  getGoogleSession,
  isGoogleTokenExpiringSoon,
  readFromGoogleDrive,
  restoreGoogleSession,
  writeToGoogleDrive
} from './googleDriveProvider.js';
import {
  connectKDrive,
  DEFAULT_KDRIVE_FILE_PATH,
  disconnectKDrive,
  getKDriveSession,
  KDRIVE_APPS_SCRIPT_CODE,
  readFromKDrive,
  restoreKDriveSession,
  writeToKDrive
} from './kDriveProvider.js';
import {
  createNewLocalFile,
  getLinkedFileHandle,
  isFileSystemAccessSupported,
  pickExistingLocalFile,
  readFromLocalFile,
  writeToLocalFile
} from './localFileProvider.js';
import {
  connectOneDrive,
  disconnectOneDrive,
  getOneDriveSession,
  readFromOneDrive,
  writeToOneDrive
} from './oneDriveProvider.js';

export async function restoreStorageSessions() {
  await Promise.all([
    restoreGoogleSession(APP_CONFIG.googleClientId),
    restoreKDriveSession()
  ]);
}

export async function trySilentProviderRefresh(settings) {
  if (settings.provider !== 'googleDrive') return false;
  const hint = settings.verifiedEmail || settings.expectedEmail || getGoogleSession().knownEmail || '';
  if (!hint || !APP_CONFIG.googleClientId) return false;
  if (!isGoogleTokenExpiringSoon(10 * 60 * 1000)) return true;

  try {
    const res = await ensureGoogleToken(APP_CONFIG.googleClientId, {
      interactive: false,
      hintEmail: hint
    });
    if (!res.token) return false;
    if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
      await disconnectGoogle();
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function connectStorageProvider(settings, options = {}) {
  if (settings.provider === 'googleDrive') {
    const hint = settings.verifiedEmail || settings.expectedEmail || getGoogleSession().knownEmail || '';
    const email = await connectGoogle(APP_CONFIG.googleClientId, {
      interactive: true,
      forceSelectAccount: !hint,
      hintEmail: hint
    });
    if (!matchesExpectedEmail(email, settings.expectedEmail)) {
      await disconnectGoogle();
      return { ok: false, reason: 'email_mismatch', email };
    }
    return { ok: true, email };
  }

  if (settings.provider === 'kDrive') {
    const conn = await connectKDrive({
      mode: options.mode ?? settings.kdriveMode ?? 'appsScript',
      proxyUrl: options.proxyUrl ?? settings.kdriveProxyUrl,
      driveInput: options.driveInput ?? settings.kdriveId,
      username: options.username ?? settings.kdriveEmail,
      appPassword: options.appPassword,
      filePath: options.filePath ?? settings.kdrivePath
    });
    if (!matchesExpectedEmail(conn.email, settings.expectedEmail)) {
      await disconnectKDrive();
      return { ok: false, reason: 'email_mismatch', email: conn.email || conn.label };
    }
    return { ok: true, email: conn.email, label: conn.label };
  }

  if (settings.provider === 'oneDrive') {
    const email = await connectOneDrive(APP_CONFIG.oneDriveClientId);
    if (!matchesExpectedEmail(email, settings.expectedEmail)) {
      disconnectOneDrive();
      return { ok: false, reason: 'email_mismatch', email };
    }
    return { ok: true, email };
  }

  if (settings.provider === 'localFile') {
    const existing = await getLinkedFileHandle();
    const handle = existing || (await pickExistingLocalFile());
    return { ok: true, fileName: handle.name };
  }

  return { ok: true };
}

export async function disconnectStorageProvider(provider) {
  if (provider === 'googleDrive') await disconnectGoogle();
  if (provider === 'kDrive') await disconnectKDrive();
  if (provider === 'oneDrive') disconnectOneDrive();
}

export async function getStorageStatus(settings, t) {
  if (settings.provider === 'browser') {
    return {
      tone: 'danger',
      ready: false,
      label: t.statusBrowser,
      banner: t.storageBannerBrowser
    };
  }
  if (settings.provider === 'localFile') {
    const handle = await getLinkedFileHandle();
    return handle
      ? {
          tone: 'danger',
          ready: true,
          label: t.statusLocalFile,
          banner: t.storageBannerLocalLinked(handle.name)
        }
      : {
          tone: 'danger',
          ready: false,
          label: t.statusLocalFile,
          banner: t.storageBannerLocalUnlinked
        };
  }
  if (settings.provider === 'googleDrive') {
    const sess = getGoogleSession();
    return sess.connected
      ? { tone: 'ok', ready: true, label: `Google Drive • ${sess.email || t.statusSynced}`, banner: '' }
      : { tone: 'warn', ready: false, label: `Google Drive • ${t.statusPending}`, banner: t.storageBannerDriveDisconnected };
  }
  if (settings.provider === 'kDrive') {
    const sess = getKDriveSession();
    return sess.connected
      ? { tone: 'ok', ready: true, label: `Infomaniak kDrive • ${sess.email}`, banner: '' }
      : { tone: 'warn', ready: false, label: `Infomaniak kDrive • ${t.statusPending}`, banner: t.storageBannerDriveDisconnected };
  }
  if (settings.provider === 'oneDrive') {
    const sess = getOneDriveSession();
    return sess.connected
      ? { tone: 'ok', ready: true, label: `OneDrive • ${sess.email || t.statusSynced}`, banner: '' }
      : { tone: 'warn', ready: false, label: `OneDrive • ${t.statusPending}`, banner: t.storageBannerDriveDisconnected };
  }
  return {
    tone: 'danger',
    ready: false,
    label: t.statusBrowser,
    banner: t.storageBannerBrowser
  };
}

export async function loadRemoteData(settings) {
  if (settings.provider === 'localFile') {
    const handle = await getLinkedFileHandle();
    if (!handle) return null;
    return await readFromLocalFile();
  }
  if (settings.provider === 'googleDrive') {
    if (!getGoogleSession().connected) {
      const hint = settings.verifiedEmail || settings.expectedEmail || getGoogleSession().knownEmail || '';
      const res = await ensureGoogleToken(APP_CONFIG.googleClientId, {
        interactive: true,
        forceSelectAccount: false,
        hintEmail: hint
      });
      if (!res.token) return null;
      if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
        await disconnectGoogle();
        throw new Error(`Unauthorized Google account: ${res.email || 'unknown'}`);
      }
    }
    return await readFromGoogleDrive();
  }
  if (settings.provider === 'kDrive') {
    if (!getKDriveSession().connected) return null;
    return await readFromKDrive();
  }
  if (settings.provider === 'oneDrive') {
    if (!getOneDriveSession().connected) return null;
    return await readFromOneDrive();
  }
  return null;
}

export async function saveRemoteData(settings, data) {
  if (settings.provider === 'localFile') {
    const handle = await getLinkedFileHandle();
    if (!handle) return false;
    await writeToLocalFile(data);
    return true;
  }
  if (settings.provider === 'googleDrive') {
    if (!getGoogleSession().connected) {
      const hint = settings.verifiedEmail || settings.expectedEmail || getGoogleSession().knownEmail || '';
      const res = await ensureGoogleToken(APP_CONFIG.googleClientId, {
        interactive: true,
        forceSelectAccount: false,
        hintEmail: hint
      });
      if (!res.token) return false;
      if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
        await disconnectGoogle();
        throw new Error(`Unauthorized Google account: ${res.email || 'unknown'}`);
      }
    }
    await writeToGoogleDrive(data);
    return true;
  }
  if (settings.provider === 'kDrive') {
    if (!getKDriveSession().connected) return false;
    await writeToKDrive(data);
    return true;
  }
  if (settings.provider === 'oneDrive') {
    if (!getOneDriveSession().connected) return false;
    await writeToOneDrive(data);
    return true;
  }
  return true;
}

export {
  createNewLocalFile,
  DEFAULT_KDRIVE_FILE_PATH,
  getKDriveSession,
  isFileSystemAccessSupported,
  KDRIVE_APPS_SCRIPT_CODE,
  pickExistingLocalFile
};
