export function normalizeCategoryPath(raw) {
  return String(raw || '')
    .split(/\s+\/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' / ');
}

export function getCategoryParent(path) {
  const parts = normalizeCategoryPath(path).split(' / ').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join(' / ');
}

export function getCategoryLeaf(path) {
  const parts = normalizeCategoryPath(path).split(' / ').filter(Boolean);
  return parts[parts.length - 1] || '';
}

export function isDescendantOrSelf(candidatePath, ancestorPath) {
  const cand = normalizeCategoryPath(candidatePath);
  const anc = normalizeCategoryPath(ancestorPath);
  if (!cand || !anc) return false;
  return cand === anc || cand.startsWith(anc + ' / ');
}

export function matchesCategoryFilter(linkCategory, activeCategory) {
  if (!activeCategory || activeCategory === 'all') return true;
  return isDescendantOrSelf(linkCategory, activeCategory);
}

/**
 * Ensures every parent segment of nested paths exists in categories, preserving order.
 */
export function ensureHierarchy(categories) {
  const result = [];
  const seen = new Set();

  const addUnique = (p) => {
    const norm = normalizeCategoryPath(p);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      result.push(norm);
    }
  };

  for (const raw of categories || []) {
    const norm = normalizeCategoryPath(raw);
    if (!norm) continue;
    const parts = norm.split(' / ');
    for (let i = 1; i <= parts.length; i++) {
      addUnique(parts.slice(0, i).join(' / '));
    }
  }
  return result;
}

/**
 * Builds ordered hierarchical nodes from a flat list of category paths.
 */
export function buildCategoryTree(categories) {
  const ordered = ensureHierarchy(categories);
  const nodeMap = new Map();
  const roots = [];

  for (const path of ordered) {
    const node = {
      path,
      leaf: getCategoryLeaf(path),
      parent: getCategoryParent(path),
      depth: path.split(' / ').length - 1,
      children: []
    };
    nodeMap.set(path, node);
  }

  for (const node of nodeMap.values()) {
    if (node.parent && nodeMap.has(node.parent)) {
      nodeMap.get(node.parent).children.push(node);
    } else {
      roots.push(node);
    }
  }

  return roots;
}

function replacePrefix(path, oldPrefix, newPrefix) {
  if (path === oldPrefix) return newPrefix;
  if (path.startsWith(oldPrefix + ' / ')) {
    return newPrefix + path.slice(oldPrefix.length);
  }
  return path;
}

/**
 * Moves a category (and all its subcategories + links) via drag & drop.
 * position: 'inside' | 'before' | 'after' | 'root'
 */
export function moveCategory(data, sourcePath, targetPath, position = 'inside') {
  const src = normalizeCategoryPath(sourcePath);
  const tgt = targetPath ? normalizeCategoryPath(targetPath) : '';

  if (!src) return { moved: false, newPath: src };
  if (position !== 'root' && (!tgt || isDescendantOrSelf(tgt, src))) {
    return { moved: false, newPath: src };
  }

  const newParent =
    position === 'root'
      ? ''
      : position === 'inside'
      ? tgt
      : getCategoryParent(tgt);

  const leaf = getCategoryLeaf(src);
  const newPath = newParent ? `${newParent} / ${leaf}` : leaf;

  const allCats = ensureHierarchy(data.categories);
  // Prevent collision with a distinct existing sibling
  if (newPath !== src && allCats.includes(newPath)) {
    return { moved: false, newPath: src, reason: 'duplicate' };
  }

  const movingSubtree = allCats.filter((c) => isDescendantOrSelf(c, src));
  const remaining = allCats.filter((c) => !isDescendantOrSelf(c, src));
  const renamedSubtree = movingSubtree.map((c) => replacePrefix(c, src, newPath));

  let insertIndex = remaining.length;
  if (position === 'before') {
    const idx = remaining.indexOf(tgt);
    if (idx !== -1) insertIndex = idx;
  } else if (position === 'after') {
    const idx = remaining.indexOf(tgt);
    if (idx !== -1) {
      let endIdx = idx + 1;
      while (endIdx < remaining.length && isDescendantOrSelf(remaining[endIdx], tgt)) {
        endIdx++;
      }
      insertIndex = endIdx;
    }
  } else if (position === 'inside') {
    const idx = remaining.indexOf(tgt);
    if (idx !== -1) {
      let endIdx = idx + 1;
      while (endIdx < remaining.length && isDescendantOrSelf(remaining[endIdx], tgt)) {
        endIdx++;
      }
      insertIndex = endIdx;
    }
  } else if (position === 'root') {
    insertIndex = remaining.length;
  }

  remaining.splice(insertIndex, 0, ...renamedSubtree);
  data.categories = ensureHierarchy(remaining);

  data.links.forEach((link) => {
    const norm = normalizeCategoryPath(link.category);
    if (isDescendantOrSelf(norm, src)) {
      link.category = replacePrefix(norm, src, newPath);
    }
  });

  return { moved: true, newPath };
}

export function renameCategoryPath(data, oldPath, newLeafRaw) {
  const oldNorm = normalizeCategoryPath(oldPath);
  const newLeaf = String(newLeafRaw || '').replace(/\s+\/\s+/g, ' - ').trim();
  if (!oldNorm || !newLeaf) return { renamed: false, newPath: oldNorm };

  const parent = getCategoryParent(oldNorm);
  const newPath = parent ? `${parent} / ${newLeaf}` : newLeaf;
  if (newPath === oldNorm) return { renamed: false, newPath: oldNorm };

  const allCats = ensureHierarchy(data.categories);
  if (allCats.includes(newPath)) {
    return { renamed: false, newPath: oldNorm, reason: 'duplicate' };
  }

  data.categories = ensureHierarchy(
    allCats.map((c) => replacePrefix(c, oldNorm, newPath))
  );
  data.links.forEach((link) => {
    const norm = normalizeCategoryPath(link.category);
    if (isDescendantOrSelf(norm, oldNorm)) {
      link.category = replacePrefix(norm, oldNorm, newPath);
    }
  });

  return { renamed: true, newPath };
}

export function deleteCategoryPath(data, targetPath, fallbackCategory, options = {}) {
  const tgt = normalizeCategoryPath(targetPath);
  const parent = getCategoryParent(tgt);
  const mode = options.mode === 'delete' ? 'delete' : 'move';

  const remaining = ensureHierarchy(data.categories).filter(
    (c) => !isDescendantOrSelf(c, tgt)
  );
  if (remaining.length === 0) {
    return null;
  }

  data.categories = remaining;

  if (mode === 'delete') {
    data.links = data.links.filter((link) => !isDescendantOrSelf(link.category, tgt));
    return null;
  }

  const explicitDest = options.destination ? normalizeCategoryPath(options.destination) : '';
  const destination =
    explicitDest && remaining.includes(explicitDest)
      ? explicitDest
      : parent && remaining.includes(parent)
      ? parent
      : remaining.includes(fallbackCategory)
      ? fallbackCategory
      : remaining[0];

  data.links.forEach((link) => {
    if (isDescendantOrSelf(link.category, tgt)) {
      link.category = destination;
    }
  });

  return destination;
}
