import { ensureHierarchy } from './categories.js';
import { getHost, normalizeUrl } from './preview.js';

/**
 * RFC 4180 compliant CSV parser supporting multi-line quoted fields and escaped quotes.
 */
function parseCsvMatrix(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const clean = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function detectCsvDelimiter(firstLine) {
  const commas = (firstLine.match(/,/g) || []).length;
  const semis = (firstLine.match(/;/g) || []).length;
  return semis > commas ? ';' : ',';
}

function cleanFolderName(rawFolder, fallbackCategory) {
  const trimmed = String(rawFolder || '').trim();
  if (!trimmed) return fallbackCategory;
  const stripped = trimmed.replace(/^Imported from [^/]+\s*\/\s*/i, '').trim();
  return stripped || trimmed;
}

function makeLinkId(idx) {
  return `imp-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
}

export function importFromJson(text, fallbackCategory = 'Général') {
  const parsed = JSON.parse(text);
  const rawLinks = Array.isArray(parsed) ? parsed : parsed?.links;
  if (!Array.isArray(rawLinks)) {
    throw new Error('JSON invalide : tableau "links" manquant.');
  }

  const categorySet = new Set(Array.isArray(parsed?.categories) ? parsed.categories : []);
  const links = [];

  rawLinks.forEach((item, idx) => {
    const url = normalizeUrl(item?.url || item?.href);
    if (!url) return;
    const category = String(item.category || item.folder || fallbackCategory).trim() || fallbackCategory;
    categorySet.add(category);

    links.push({
      id: item.id || makeLinkId(idx),
      name: String(item.name || item.title || getHost(url)).trim(),
      url,
      category,
      description: String(item.description || item.note || item.excerpt || '').trim(),
      previewImage: String(item.previewImage || item.cover || '').trim(),
      pinned: Boolean(item.pinned),
      lastUsedAt: Number(item.lastUsedAt) || Date.now()
    });
  });

  return {
    version: 1,
    updatedAt: Date.now(),
    categories: ensureHierarchy(Array.from(categorySet)),
    links
  };
}

export function importFromCsv(text, fallbackCategory = 'Général') {
  const firstBreak = text.search(/\r?\n/);
  const headerSample = firstBreak === -1 ? text : text.slice(0, firstBreak);
  const delimiter = detectCsvDelimiter(headerSample);
  const matrix = parseCsvMatrix(text, delimiter).filter((r) => r.some((c) => c.trim() !== ''));

  if (matrix.length < 2) {
    throw new Error('CSV vide ou sans ligne d’en-tête.');
  }

  const headers = matrix[0].map((h) => h.trim().toLowerCase());
  const col = (...names) => names.map((n) => headers.indexOf(n)).find((idx) => idx !== -1) ?? -1;

  const idxUrl = col('url', 'href', 'link');
  if (idxUrl === -1) {
    throw new Error('Colonne "url" introuvable dans le CSV.');
  }

  const idxTitle = col('title', 'name', 'nom');
  const idxFolder = col('folder', 'category', 'categorie', 'catégorie');
  const idxNote = col('note', 'description', 'desc');
  const idxExcerpt = col('excerpt');
  const idxCover = col('cover', 'previewimage', 'image');
  const idxCreated = col('created', 'lastusedat', 'date');
  const idxTags = col('tags');

  const categorySet = new Set();
  const links = [];

  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i];
    const url = normalizeUrl(row[idxUrl]);
    if (!url || !/^https?:\/\//i.test(url)) continue;

    const rawFolder = idxFolder !== -1 ? row[idxFolder] : '';
    const category = cleanFolderName(rawFolder, fallbackCategory);
    categorySet.add(category);

    const title = idxTitle !== -1 ? row[idxTitle].trim() : '';
    const note = idxNote !== -1 ? row[idxNote].trim() : '';
    const excerpt = idxExcerpt !== -1 ? row[idxExcerpt].trim() : '';
    const tags = idxTags !== -1 ? row[idxTags].trim() : '';
    const description = note || excerpt || (tags ? `Tags: ${tags}` : '');
    const previewImage = idxCover !== -1 ? row[idxCover].trim() : '';

    let lastUsedAt = Date.now();
    if (idxCreated !== -1 && row[idxCreated]?.trim()) {
      const parsedDate = Date.parse(row[idxCreated].trim());
      if (!Number.isNaN(parsedDate)) lastUsedAt = parsedDate;
    }

    links.push({
      id: makeLinkId(i),
      name: title || getHost(url),
      url,
      category,
      description,
      previewImage,
      lastUsedAt
    });
  }

  return {
    version: 1,
    updatedAt: Date.now(),
    categories: ensureHierarchy(Array.from(categorySet)),
    links
  };
}

export function importFromTxt(text, fallbackCategory = 'Général') {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));

  const links = [];
  lines.forEach((line, idx) => {
    let name = '';
    let rawUrl = line;

    const pipeParts = line.split('|');
    if (pipeParts.length >= 2 && /https?:\/\//i.test(pipeParts[1])) {
      name = pipeParts[0].trim();
      rawUrl = pipeParts[1].trim();
    }

    const url = normalizeUrl(rawUrl);
    if (!url || !/^https?:\/\//i.test(url)) return;

    links.push({
      id: makeLinkId(idx),
      name: name || getHost(url),
      url,
      category: fallbackCategory,
      description: '',
      previewImage: '',
      lastUsedAt: Date.now()
    });
  });

  return {
    version: 1,
    updatedAt: Date.now(),
    categories: [fallbackCategory],
    links
  };
}

export function importByFormat(format, text, fallbackCategory) {
  if (format === 'json') return importFromJson(text, fallbackCategory);
  if (format === 'csv') return importFromCsv(text, fallbackCategory);
  if (format === 'txt') return importFromTxt(text, fallbackCategory);
  throw new Error(`Unsupported format: ${format}`);
}

function escapeCsvCell(value) {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function exportToJson(data) {
  return JSON.stringify(data, null, 2);
}

export function exportToCsv(data) {
  const header = 'id,title,note,excerpt,url,folder,tags,created,cover';
  const rows = (data?.links || []).map((l) => {
    const created = l.lastUsedAt ? new Date(l.lastUsedAt).toISOString() : '';
    return [
      l.id || '',
      l.name || '',
      l.description || '',
      '',
      l.url || '',
      l.category || '',
      '',
      created,
      l.previewImage || ''
    ]
      .map(escapeCsvCell)
      .join(',');
  });
  return '\uFEFF' + [header, ...rows].join('\r\n');
}

export function exportToTxt(data) {
  return (data?.links || [])
    .map((l) => (l.name ? `${l.name} | ${l.url}` : l.url))
    .join('\r\n');
}

export function exportByFormat(format, data) {
  if (format === 'json') {
    return { content: exportToJson(data), mime: 'application/json;charset=utf-8', ext: 'json' };
  }
  if (format === 'csv') {
    return { content: exportToCsv(data), mime: 'text/csv;charset=utf-8', ext: 'csv' };
  }
  if (format === 'txt') {
    return { content: exportToTxt(data), mime: 'text/plain;charset=utf-8', ext: 'txt' };
  }
  throw new Error(`Unsupported format: ${format}`);
}

export function downloadExportFile(format, data, baseName = 'babel-hub-backup') {
  const { content, mime, ext } = exportByFormat(format, data);
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
