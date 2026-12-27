import crypto from 'node:crypto';

export type ShareRole = 'viewer' | 'editor';

export interface ShareTokenPayload {
  docId: string;
  roomId: string;
  docTitle: string;
  role: ShareRole;
  ver: number;
  exp: number; // Unix ms
}

const ID_RE = /^[a-zA-Z0-9_-]{3,80}$/;
const ROOM_RE = /^nabin-word:[a-zA-Z0-9_-]{3,88}$/;

const FALLBACK_DEV_SECRET = crypto.randomBytes(32);

export function getSigningSecret(liveblocksSecretKey?: string): Buffer {
  const configured = process.env.SHARE_TOKEN_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash('sha256').update(configured).digest();
  }
  const lb = (liveblocksSecretKey ?? process.env.LIVEBLOCKS_SECRET_KEY)?.trim();
  if (lb) {
    return crypto
      .createHmac('sha256', lb)
      .update('nabin-workspace:word-share-signing:v1')
      .digest();
  }
  return FALLBACK_DEV_SECRET;
}

export function isValidDocId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

export function isValidRoomId(value: unknown): value is string {
  return typeof value === 'string' && ROOM_RE.test(value);
}

export function sanitizeDocTitle(value: unknown): string {
  if (typeof value !== 'string') return 'Shared Document';
  const cleaned = value.replace(/[\r\n\t]+/g, ' ').trim();
  return (cleaned || 'Shared Document').slice(0, 120);
}

export function sanitizeDisplayName(value: unknown): string {
  if (typeof value !== 'string') return 'Guest';
  const cleaned = value.replace(/[\r\n\t<>]+/g, ' ').trim();
  return (cleaned || 'Guest').slice(0, 40);
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64Url(input: string): Buffer {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function signBody(bodyB64: string, secret: Buffer): Buffer {
  return crypto.createHmac('sha256', secret).update(bodyB64).digest();
}

export function createRoomId(docId: string, version: number): string {
  return `nabin-word:${docId}-v${version}`;
}

export function signShareToken(
  payload: ShareTokenPayload,
  secret: Buffer
): string {
  const bodyB64 = toBase64Url(JSON.stringify(payload));
  const sigB64 = toBase64Url(signBody(bodyB64, secret));
  return `${bodyB64}.${sigB64}`;
}

export type VerifyTokenResult =
  | { ok: true; payload: ShareTokenPayload }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' | 'revoked' };

export function verifyShareToken(
  token: unknown,
  secret: Buffer,
  store?: ShareStateStore,
  nowMs = Date.now()
): VerifyTokenResult {
  if (typeof token !== 'string') return { ok: false, reason: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, reason: 'malformed' };
  }
  const [bodyB64, sigB64] = parts;

  let actualSig: Buffer;
  try {
    actualSig = fromBase64Url(sigB64);
  } catch {
    return { ok: false, reason: 'malformed' };
  }
  const expectedSig = signBody(bodyB64, secret);
  if (
    actualSig.length !== expectedSig.length ||
    !crypto.timingSafeEqual(actualSig, expectedSig)
  ) {
    return { ok: false, reason: 'bad_signature' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(bodyB64).toString('utf8'));
  } catch {
    return { ok: false, reason: 'malformed' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, reason: 'malformed' };
  }
  const p = parsed as Record<string, unknown>;
  if (
    !isValidDocId(p.docId) ||
    !isValidRoomId(p.roomId) ||
    (p.role !== 'viewer' && p.role !== 'editor') ||
    typeof p.ver !== 'number' ||
    !Number.isInteger(p.ver) ||
    p.ver < 1 ||
    typeof p.exp !== 'number' ||
    !Number.isFinite(p.exp)
  ) {
    return { ok: false, reason: 'malformed' };
  }

  const payload: ShareTokenPayload = {
    docId: p.docId,
    roomId: p.roomId,
    docTitle: sanitizeDocTitle(p.docTitle),
    role: p.role,
    ver: p.ver,
    exp: p.exp,
  };

  if (payload.exp <= nowMs) {
    return { ok: false, reason: 'expired' };
  }

  if (store) {
    const activeVer = store.getVersion(payload.docId);
    if (payload.ver < activeVer) {
      return { ok: false, reason: 'revoked' };
    }
    if (store.isTokenRevoked(token)) {
      return { ok: false, reason: 'revoked' };
    }
  }

  return { ok: true, payload };
}

/**
 * Tracks active room versions & revoked token digests per document.
 * Note: Stored in process memory (resets on server restart unless backed by a DB).
 */
export class ShareStateStore {
  private readonly versions = new Map<string, number>();
  private readonly revokedDigests = new Set<string>();

  getVersion(docId: string): number {
    return this.versions.get(docId) ?? 1;
  }

  bumpVersion(docId: string, minCurrent = 1): number {
    const next = Math.max(this.getVersion(docId), minCurrent) + 1;
    this.versions.set(docId, next);
    return next;
  }

  revokeToken(token: string): void {
    const digest = crypto.createHash('sha256').update(token).digest('hex');
    this.revokedDigests.add(digest);
  }

  isTokenRevoked(token: string): boolean {
    const digest = crypto.createHash('sha256').update(token).digest('hex');
    return this.revokedDigests.has(digest);
  }
}

export function extractBearerOrBodyToken(
  authHeader: string | undefined,
  bodyToken: unknown
): string | null {
  if (typeof bodyToken === 'string' && bodyToken.trim()) {
    return bodyToken.trim();
  }
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const t = authHeader.slice(7).trim();
    if (t) return t;
  }
  return null;
}

export function colorForName(name: string): string {
  const palette = [
    '#1D4ED8',
    '#0F766E',
    '#B45309',
    '#7C3AED',
    '#BE123C',
    '#0369A1',
    '#4338CA',
    '#15803D',
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}
