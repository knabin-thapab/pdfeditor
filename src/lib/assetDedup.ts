/**
 * Content-addressed image asset deduplication helpers.
 * Stores every unique image ONCE in IndexedDB `assets` store and replaces inline
 * `data:image/...` strings inside documents and version snapshots with lightweight
 * `asset://<hash>` references.
 */

export const ASSET_PREFIX = 'asset://';

/**
 * Computes a fast deterministic content hash for a data URL string.
 * Uses Web Crypto SHA-256 when available (browser HTTPS / Node 20+), with a
 * synchronous 64-bit FNV-1a fallback for any constrained context.
 */
export async function hashAssetContent(dataUrl: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const encoded = new TextEncoder().encode(dataUrl);
      const digest = await crypto.subtle.digest('SHA-256', encoded);
      const bytes = Array.from(new Uint8Array(digest));
      return bytes
        .slice(0, 16)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fall through to deterministic FNV-1a hash
    }
  }
  let h1 = 0xdeadbeef ^ dataUrl.length;
  let h2 = 0x41c6ce57 ^ dataUrl.length;
  for (let i = 0; i < dataUrl.length; i++) {
    const ch = dataUrl.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function isAssetRef(value: string | undefined): value is string {
  return Boolean(value && value.startsWith(ASSET_PREFIX));
}

export function extractHashFromRef(ref: string): string {
  return ref.slice(ASSET_PREFIX.length);
}

/**
 * Extracts all unique `asset://<hash>` strings anywhere inside a JSON-serializable state object.
 */
export function collectAssetRefsFromValue(value: unknown, out = new Set<string>()): Set<string> {
  if (!value) return out;
  if (typeof value === 'string') {
    if (value.startsWith(ASSET_PREFIX)) {
      out.add(value.slice(ASSET_PREFIX.length));
    } else if (value.includes(ASSET_PREFIX)) {
      const re = /asset:\/\/([a-f0-9]{16,64})/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(value)) !== null) {
        out.add(m[1]);
      }
    }
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAssetRefsFromValue(item, out);
    return out;
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, unknown>)) {
      collectAssetRefsFromValue(v, out);
    }
  }
  return out;
}

const DATA_URL_IMAGE_RE = /data:image\/[a-zA-Z0-9+.-]+;base64,[A-Za-z0-9+/=]+/g;

/**
 * Replaces every inline `data:image/...` string anywhere inside a cloned state object
 * with `asset://<hash>`, calling `storeFn(hash, dataUrl)` once per unique image.
 */
export async function dehydrateImagesDeep<T>(
  value: T,
  storeFn: (hash: string, dataUrl: string) => Promise<void>
): Promise<T> {
  const seen = new Map<string, string>();

  const replaceDataUrl = async (dataUrl: string): Promise<string> => {
    if (dataUrl.length < 512) return dataUrl; // Keep tiny inline icons/1px images inline
    const cached = seen.get(dataUrl);
    if (cached) return cached;
    const hash = await hashAssetContent(dataUrl);
    await storeFn(hash, dataUrl);
    const ref = `${ASSET_PREFIX}${hash}`;
    seen.set(dataUrl, ref);
    return ref;
  };

  const walk = async (node: unknown): Promise<unknown> => {
    if (typeof node === 'string') {
      if (node.startsWith('data:image/') && !node.includes('"')) {
        return replaceDataUrl(node);
      }
      if (node.includes('data:image/')) {
        const matches = Array.from(new Set(node.match(DATA_URL_IMAGE_RE) || []));
        let updated = node;
        for (const m of matches) {
          const ref = await replaceDataUrl(m);
          updated = updated.split(m).join(ref);
        }
        return updated;
      }
      return node;
    }
    if (Array.isArray(node)) {
      const next = [];
      for (const item of node) next.push(await walk(item));
      return next;
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = await walk(v);
      }
      return out;
    }
    return node;
  };

  return (await walk(value)) as T;
}

/**
 * Restores `asset://<hash>` references inside a state object back to their live data URLs
 * using `loadFn(hash)`. Never mutates input; keeps unresolved refs safely intact.
 */
export async function hydrateImagesDeep<T>(
  value: T,
  loadFn: (hash: string) => Promise<string | null>
): Promise<T> {
  const cache = new Map<string, string | null>();

  const resolveHash = async (hash: string): Promise<string | null> => {
    if (cache.has(hash)) return cache.get(hash) ?? null;
    const url = await loadFn(hash);
    cache.set(hash, url);
    return url;
  };

  const walk = async (node: unknown): Promise<unknown> => {
    if (typeof node === 'string') {
      if (node.startsWith(ASSET_PREFIX) && !node.includes('"') && !node.includes('<')) {
        const resolved = await resolveHash(node.slice(ASSET_PREFIX.length));
        return resolved ?? node;
      }
      if (node.includes(ASSET_PREFIX)) {
        const matches = Array.from(new Set(node.match(/asset:\/\/([a-f0-9]{16,64})/gi) || []));
        let updated = node;
        for (const ref of matches) {
          const resolved = await resolveHash(ref.slice(ASSET_PREFIX.length));
          if (resolved) updated = updated.split(ref).join(resolved);
        }
        return updated;
      }
      return node;
    }
    if (Array.isArray(node)) {
      const next = [];
      for (const item of node) next.push(await walk(item));
      return next;
    }
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = await walk(v);
      }
      return out;
    }
    return node;
  };

  return (await walk(value)) as T;
}
