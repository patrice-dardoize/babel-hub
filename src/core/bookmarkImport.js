import { normalizeUrl } from './preview.js';

/**
 * Parses a Netscape / Raindrop.io / browser bookmarks HTML export
 * into GlassLinks { version, updatedAt, categories, links } data.
 */
export function parseBookmarkHtml(htmlText, fallbackCategory = 'Général') {
  const doc = new DOMParser().parseFromString(htmlText, 'text/html');
  const links = [];
  const categorySet = new Set();
  const folderStack = [];
  let pendingFolder = null;

  function walk(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;

    if (tag === 'H3') {
      const name = node.textContent.trim();
      if (name) pendingFolder = name;
    }

    if (tag === 'DL') {
      const pushed = Boolean(pendingFolder);
      if (pushed) {
        folderStack.push(pendingFolder);
        pendingFolder = null;
      }
      for (const child of node.children) {
        walk(child);
      }
      if (pushed) folderStack.pop();
      return;
    }

    if (tag === 'A') {
      const rawHref = node.getAttribute('href');
      const url = normalizeUrl(rawHref);
      if (url && /^https?:\/\//i.test(url)) {
        const category = folderStack[folderStack.length - 1] || fallbackCategory;
        categorySet.add(category);

        const name = node.textContent.trim() || url;
        const previewImage = (node.getAttribute('data-cover') || '').trim();
        const rawTs = Number(
          node.getAttribute('last_modified') || node.getAttribute('add_date') || 0
        );
        const lastUsedAt = rawTs > 0 ? (rawTs < 1e12 ? rawTs * 1000 : rawTs) : Date.now();
        const tags = (node.getAttribute('tags') || '').trim();

        links.push({
          id: 'imp-' + Date.now() + '-' + links.length + '-' + Math.random().toString(36).slice(2, 5),
          name,
          url,
          category,
          description: tags ? `Tags: ${tags}` : '',
          previewImage,
          lastUsedAt
        });
      }
    }

    for (const child of node.children) {
      walk(child);
    }
  }

  walk(doc.body);

  return {
    version: 1,
    updatedAt: Date.now(),
    categories: Array.from(categorySet),
    links
  };
}
