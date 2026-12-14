import { matchesExpectedEmail } from '../auth/auth.js';
import { APP_CONFIG } from '../config.js';
import { kvDel } from '../core/db.js';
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
  ensureOneDriveToken,
  getOneDriveSession,
  isOneDriveTokenExpiringSoon,
  readFromOneDrive,
  restoreOneDriveSession,
  writeToOneDrive
} from './oneDriveProvider.js';

export async function restoreStorageSessions() {
  await restoreGoogleSession(APP_CONFIG.googleClientId);
  await restoreOneDriveSession(APP_CONFIG.oneDriveClientId);
  await kvDel('kdrive_session').catch(() => {});
}

export async function trySilentProviderRefresh(settings) {
  if (settings.provider === 'googleDrive') {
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

  if (settings.provider === 'oneDrive') {
    if (!APP_CONFIG.oneDriveClientId) return false;
    const sess = getOneDriveSession();
    if (!sess.hasRefreshToken && sess.connected) return true;
    if (!sess.hasRefreshToken) return false;
    if (!isOneDriveTokenExpiringSoon(10 * 60 * 1000)) return true;

    try {
      const hint = settings.verifiedEmail || settings.expectedEmail || sess.knownEmail || '';
      const res = await ensureOneDriveToken(APP_CONFIG.oneDriveClientId, {
        interactive: false,
        hintEmail: hint
      });
      if (!res.token) return false;
      if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
        await disconnectOneDrive();
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export async function connectStorageProvider(settings) {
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

  if (settings.provider === 'oneDrive') {
    const hint = settings.verifiedEmail || settings.expectedEmail || getOneDriveSession().knownEmail || '';
    const email = await connectOneDrive(APP_CONFIG.oneDriveClientId, {
      interactive: true,
      forceSelectAccount: !hint,
      hintEmail: hint
    });
    if (!matchesExpectedEmail(email, settings.expectedEmail)) {
      await disconnectOneDrive();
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
  if (provider === 'oneDrive') await disconnectOneDrive();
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
  if (settings.provider === 'oneDrive') {
    if (!getOneDriveSession().connected) {
      const hint = settings.verifiedEmail || settings.expectedEmail || getOneDriveSession().knownEmail || '';
      const res = await ensureOneDriveToken(APP_CONFIG.oneDriveClientId, {
        interactive: true,
        forceSelectAccount: false,
        hintEmail: hint
      });
      if (!res.token) return null;
      if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
        await disconnectOneDrive();
        throw new Error(`Unauthorized Microsoft account: ${res.email || 'unknown'}`);
      }
    }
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
  if (settings.provider === 'oneDrive') {
    if (!getOneDriveSession().connected) {
      const hint = settings.verifiedEmail || settings.expectedEmail || getOneDriveSession().knownEmail || '';
      const res = await ensureOneDriveToken(APP_CONFIG.oneDriveClientId, {
        interactive: true,
        forceSelectAccount: false,
        hintEmail: hint
      });
      if (!res.token) return false;
      if (!matchesExpectedEmail(res.email, settings.expectedEmail)) {
        await disconnectOneDrive();
        throw new Error(`Unauthorized Microsoft account: ${res.email || 'unknown'}`);
      }
    }
    await writeToOneDrive(data);
    return true;
  }
  return true;
}

export function getCloudAccountProfile(provider) {
  if (provider === 'googleDrive') return getGoogleSession();
  if (provider === 'oneDrive') return getOneDriveSession();
  return null;
}

export { pickExistingLocalFile, createNewLocalFile, isFileSystemAccessSupported };
