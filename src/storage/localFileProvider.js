import { kvDel, kvGet, kvSet } from '../core/db.js';

const HANDLE_KEY = 'local_file_handle';

export function isFileSystemAccessSupported() {
  return (
    typeof window.showOpenFilePicker === 'function' &&
    typeof window.showSaveFilePicker === 'function'
  );
}

async function ensurePermission(handle, mode = 'readwrite') {
  if (!handle) return false;
  if (typeof handle.queryPermission !== 'function') return true;
  const opts = { mode };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if ((await handle.requestPermission(opts)) === 'granted') return true;
  return false;
}

export async function getLinkedFileHandle() {
  try {
    return await kvGet(HANDLE_KEY, null);
  } catch {
    return null;
  }
}

export async function clearLinkedFileHandle() {
  await kvDel(HANDLE_KEY);
}

export async function pickExistingLocalFile() {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API not supported in this browser');
  }
  const [handle] = await window.showOpenFilePicker({
    multiple: false,
    types: [
      {
        description: 'GlassLinks JSON',
        accept: { 'application/json': ['.json'] }
      }
    ]
  });
  await kvSet(HANDLE_KEY, handle);
  return handle;
}

export async function createNewLocalFile() {
  if (!isFileSystemAccessSupported()) {
    throw new Error('File System Access API not supported in this browser');
  }
  const handle = await window.showSaveFilePicker({
    suggestedName: 'glasslinks-data.json',
    types: [
      {
        description: 'GlassLinks JSON',
        accept: { 'application/json': ['.json'] }
      }
    ]
  });
  await kvSet(HANDLE_KEY, handle);
  return handle;
}

export async function readFromLocalFile() {
  const handle = await getLinkedFileHandle();
  if (!handle) return null;
  const ok = await ensurePermission(handle, 'read');
  if (!ok) throw new Error('Permission denied on local file');
  const file = await handle.getFile();
  const text = await file.text();
  if (!text.trim()) return null;
  return JSON.parse(text);
}

export async function writeToLocalFile(data) {
  const handle = await getLinkedFileHandle();
  if (!handle) throw new Error('No local file linked');
  const ok = await ensurePermission(handle, 'readwrite');
  if (!ok) throw new Error('Write permission denied on local file');
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();
}

export function exportJsonDownload(data, filename = 'glasslinks-backup.json') {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
