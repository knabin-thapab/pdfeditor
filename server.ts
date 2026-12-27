import 'dotenv/config';
import express, { type Express } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { Liveblocks } from '@liveblocks/node';
import {
  ShareStateStore,
  colorForName,
  createRoomId,
  extractBearerOrBodyToken,
  getSigningSecret,
  isValidDocId,
  isValidRoomId,
  sanitizeDisplayName,
  sanitizeDocTitle,
  signShareToken,
  verifyShareToken,
} from './server/shareTokens.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DEFAULT_EXPIRY_DAYS = 30;
const MAX_EXPIRY_DAYS = 90;

export interface CreateAppOptions {
  /** Override secret key strictly for automated tests (never hardcoded in prod). */
  secretKey?: string;
  /** Custom Liveblocks authorize handler for unit testing permission enforcement. */
  authorizeOverride?: (params: {
    room: string;
    role: 'viewer' | 'editor';
    displayName: string;
    userId: string;
    permissions: readonly string[];
  }) => Promise<{ status: number; body: string }>;
}

export function createApiApp(options: CreateAppOptions = {}): {
  app: Express;
  store: ShareStateStore;
} {
  const app = express();
  const store = new ShareStateStore();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  const readSecretKey = (): string =>
    (options.secretKey ?? process.env.LIVEBLOCKS_SECRET_KEY ?? '').trim();

  // Never cache API responses or leak secrets
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/api/collab/status', (_req, res) => {
    const configured = readSecretKey().length > 0;
    res.json({
      configured,
      provider: 'liveblocks',
      freeTier: {
        collabMinutesPerMonth: 3000,
        maxConcurrentPerRoom: 10,
        maxStoragePerRoomMb: 10,
      },
    });
  });

  app.post('/api/shares/create', (req, res) => {
    const secretKey = readSecretKey();
    if (!secretKey) {
      res.status(503).json({
        configured: false,
        error:
          'LIVEBLOCKS_SECRET_KEY is not configured on the server yet. Add it in Secrets / Environment Variables.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    if (!isValidDocId(body.docId)) {
      res.status(400).json({ error: 'Invalid document ID.' });
      return;
    }

    const docId = body.docId;
    const docTitle = sanitizeDocTitle(body.docTitle);
    const rawDays = Number(body.expiresInDays);
    const expiryDays =
      Number.isFinite(rawDays) && rawDays >= 1
        ? Math.min(Math.floor(rawDays), MAX_EXPIRY_DAYS)
        : DEFAULT_EXPIRY_DAYS;

    const signingSecret = getSigningSecret(secretKey);
    const version = store.getVersion(docId);

    // Honor requested roomId only if valid and belongs to the current docId
    const expectedPrefix = `nabin-word:${docId}-v`;
    const roomId =
      isValidRoomId(body.roomId) && body.roomId.startsWith(expectedPrefix)
        ? body.roomId
        : createRoomId(docId, version);

    const exp = Date.now() + expiryDays * 24 * 60 * 60 * 1000;
    const viewToken = signShareToken(
      { docId, roomId, docTitle, role: 'viewer', ver: version, exp },
      signingSecret
    );
    const editToken = signShareToken(
      { docId, roomId, docTitle, role: 'editor', ver: version, exp },
      signingSecret
    );

    res.json({
      configured: true,
      provider: 'liveblocks',
      docId,
      docTitle,
      roomId,
      version,
      expiresAt: exp,
      viewToken,
      editToken,
    });
  });

  app.get('/api/shares/verify', (req, res) => {
    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const secretKey = readSecretKey();
    const signingSecret = getSigningSecret(secretKey || undefined);
    const result = verifyShareToken(token, signingSecret, store);

    if (!result.ok) {
      const status = result.reason === 'expired' || result.reason === 'revoked' ? 401 : 400;
      const message =
        result.reason === 'expired'
          ? 'This share link has expired.'
          : result.reason === 'revoked'
            ? 'This share link was revoked by the document owner.'
            : 'Invalid share link.';
      res.status(status).json({ valid: false, reason: result.reason, error: message });
      return;
    }

    res.json({
      valid: true,
      configured: secretKey.length > 0,
      docId: result.payload.docId,
      docTitle: result.payload.docTitle,
      roomId: result.payload.roomId,
      role: result.payload.role,
      version: result.payload.ver,
      expiresAt: result.payload.exp,
    });
  });

  app.post('/api/shares/revoke', (req, res) => {
    const secretKey = readSecretKey();
    if (!secretKey) {
      res.status(503).json({
        configured: false,
        error: 'LIVEBLOCKS_SECRET_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const token = extractBearerOrBodyToken(req.headers.authorization, body.token);
    if (!token) {
      res.status(401).json({ error: 'Missing share token.' });
      return;
    }

    const signingSecret = getSigningSecret(secretKey);
    const result = verifyShareToken(token, signingSecret, store);
    if (!result.ok) {
      res.status(401).json({ error: 'Share token is invalid, expired, or already revoked.' });
      return;
    }
    if (result.payload.role !== 'editor') {
      res.status(403).json({ error: 'View-only links cannot revoke or rotate access.' });
      return;
    }

    store.revokeToken(token);
    const newVersion = store.bumpVersion(result.payload.docId, result.payload.ver);
    const newRoomId = createRoomId(result.payload.docId, newVersion);
    const exp = Date.now() + DEFAULT_EXPIRY_DAYS * 24 * 60 * 60 * 1000;

    const viewToken = signShareToken(
      {
        docId: result.payload.docId,
        roomId: newRoomId,
        docTitle: result.payload.docTitle,
        role: 'viewer',
        ver: newVersion,
        exp,
      },
      signingSecret
    );
    const editToken = signShareToken(
      {
        docId: result.payload.docId,
        roomId: newRoomId,
        docTitle: result.payload.docTitle,
        role: 'editor',
        ver: newVersion,
        exp,
      },
      signingSecret
    );

    res.json({
      revoked: true,
      docId: result.payload.docId,
      roomId: newRoomId,
      version: newVersion,
      expiresAt: exp,
      viewToken,
      editToken,
    });
  });

  app.post('/api/liveblocks-auth', async (req, res) => {
    const secretKey = readSecretKey();
    if (!secretKey) {
      res.status(503).json({
        error: 'LIVEBLOCKS_SECRET_KEY is not configured on the server.',
      });
      return;
    }

    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<
      string,
      unknown
    >;
    const token = extractBearerOrBodyToken(req.headers.authorization, body.token);
    const requestedRoom = typeof body.room === 'string' ? body.room.trim() : '';

    if (!token) {
      res.status(401).json({ error: 'Missing share token.' });
      return;
    }

    const signingSecret = getSigningSecret(secretKey);
    const verified = verifyShareToken(token, signingSecret, store);
    if (!verified.ok) {
      res.status(401).json({
        error:
          verified.reason === 'revoked'
            ? 'This share link has been revoked.'
            : verified.reason === 'expired'
              ? 'This share link has expired.'
              : 'Invalid share token.',
      });
      return;
    }

    // Enforce strict room binding so a token for Room A can never authorize Room B
    if (requestedRoom && requestedRoom !== verified.payload.roomId) {
      res.status(403).json({ error: 'Token is not authorized for the requested room.' });
      return;
    }

    const room = verified.payload.roomId;
    const displayName = sanitizeDisplayName(body.displayName);
    const userId = `u-${crypto.randomBytes(6).toString('hex')}`;
    const permissions =
      verified.payload.role === 'editor'
        ? (['*:write'] as const)
        : (['*:read'] as const);

    try {
      if (options.authorizeOverride) {
        const result = await options.authorizeOverride({
          room,
          role: verified.payload.role,
          displayName,
          userId,
          permissions,
        });
        res.status(result.status).type('application/json').send(result.body);
        return;
      }

      const liveblocks = new Liveblocks({ secret: secretKey });
      const session = liveblocks.prepareSession(userId, {
        userInfo: {
          name: displayName,
          color: colorForName(displayName),
          role: verified.payload.role,
        },
      });

      // Server-side permission enforcement: viewers get read-only access at Liveblocks level
      if (verified.payload.role === 'editor') {
        session.allow(room, session.FULL_ACCESS);
      } else {
        session.allow(room, session.READ_ACCESS);
      }

      const { status, body: authBody } = await session.authorize();
      res.status(status).type('application/json').send(authBody);
    } catch (err) {
      console.error('[liveblocks-auth] Authorization error:', err instanceof Error ? err.message : err);
      res.status(502).json({ error: 'Unable to authorize collaboration session right now.' });
    }
  });

  // Never fall back to HTML for unknown /api routes
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  return { app, store };
}

async function startServer() {
  const { app } = createApiApp();
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT) || 3000;

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Nabin Workspace server running at http://localhost:${port}`);
  });
}

// Only auto-start when run directly (not when imported by tests)
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === __filename) {
  void startServer();
}
