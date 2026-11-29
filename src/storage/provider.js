import { matchesExpectedEmail } from '../auth/auth.js';
import { APP_CONFIG } from '../config.js';
import {
  connectGoogle,
  disconnectGoogle,
  getGoogleSession,
  readFromGoogleDrive,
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
  getOneDriveSession,
  readFromOneDrive,
  writeToOneDrive
} from './oneDriveProvider.js';

export async function connectStorageProvider(settings) {
  if (settings.provider === 'googleDrive') {
    const email = await connectGoogle(APP_CONFIG.googleClientId);
    if (!matchesExpectedEmail(email, settings.expectedEmail)) {
      disconnectGoogle();
      return { ok: false, reason: 'email_mismatch', email };
    }
    return { ok: true, email };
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

export function disconnectStorageProvider(provider) {
  if (provider === 'googleDrive') disconnectGoogle();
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
    if (!getGoogleSession().connected) return null;
    return await readFromGoogleDrive();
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
    if (!getGoogleSession().connected) return false;
    await writeToGoogleDrive(data);
    return true;
  }
  if (settings.provider === 'oneDrive') {
    if (!getOneDriveSession().connected) return false;
    await writeToOneDrive(data);
    return true;
  }
  return true;
}

export { pickExistingLocalFile, createNewLocalFile, isFileSystemAccessSupported };
