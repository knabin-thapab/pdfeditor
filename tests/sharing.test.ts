import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  ShareStateStore,
  createRoomId,
  getSigningSecret,
  signShareToken,
  verifyShareToken,
} from '../server/shareTokens.ts';
import { createApiApp } from '../server.ts';

async function withServer(
  options: Parameters<typeof createApiApp>[0],
  fn: (baseUrl: string) => Promise<void>
) {
  const { app } = createApiApp(options);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test server');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

async function run() {
  let passed = 0;
  const test = async (name: string, fn: () => Promise<void> | void) => {
    await fn();
    passed++;
    console.log(`PASS: ${name}`);
  };

  // 1. Token signing & tampering protection
  await test('HMAC share tokens verify cleanly and reject tampering', () => {
    const secret = getSigningSecret('test-only-dummy-value-not-a-real-key');
    const store = new ShareStateStore();
    const roomId = createRoomId('doc_abc123', 1);
    const token = signShareToken(
      {
        docId: 'doc_abc123',
        roomId,
        docTitle: 'Project Plan',
        role: 'viewer',
        ver: 1,
        exp: Date.now() + 60_000,
      },
      secret
    );

    const ok = verifyShareToken(token, secret, store);
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.payload.role, 'viewer');
      assert.equal(ok.payload.roomId, roomId);
    }

    // Attempt privilege escalation: replace payload role viewer -> editor keeping original sig
    const [, sig] = token.split('.');
    const escalatedBody = Buffer.from(
      JSON.stringify({
        docId: 'doc_abc123',
        roomId,
        docTitle: 'Project Plan',
        role: 'editor',
        ver: 1,
        exp: Date.now() + 60_000,
      })
    ).toString('base64url');
    const escalated = verifyShareToken(`${escalatedBody}.${sig}`, secret, store);
    assert.equal(escalated.ok, false);
    if (!escalated.ok) assert.equal(escalated.reason, 'bad_signature');

    // Malformed
    assert.equal(verifyShareToken('not-a-token', secret, store).ok, false);
  });

  // 2. Expiry and revocation
  await test('Share tokens reject expired and revoked room versions', () => {
    const secret = getSigningSecret('test-only-dummy-value-not-a-real-key');
    const store = new ShareStateStore();
    const expired = signShareToken(
      {
        docId: 'doc_exp1',
        roomId: createRoomId('doc_exp1', 1),
        docTitle: 'Old Doc',
        role: 'editor',
        ver: 1,
        exp: Date.now() - 1000,
      },
      secret
    );
    const expRes = verifyShareToken(expired, secret, store);
    assert.equal(expRes.ok, false);
    if (!expRes.ok) assert.equal(expRes.reason, 'expired');

    const active = signShareToken(
      {
        docId: 'doc_rev1',
        roomId: createRoomId('doc_rev1', 1),
        docTitle: 'Live Doc',
        role: 'viewer',
        ver: 1,
        exp: Date.now() + 60_000,
      },
      secret
    );
    assert.equal(verifyShareToken(active, secret, store).ok, true);
    store.bumpVersion('doc_rev1', 1);
    const revRes = verifyShareToken(active, secret, store);
    assert.equal(revRes.ok, false);
    if (!revRes.ok) assert.equal(revRes.reason, 'revoked');
  });

  // 3. Unconfigured server fails closed (503, no fake tokens)
  await test('Unconfigured server returns configured:false and 503 for share creation', async () => {
    await withServer({ secretKey: '' }, async (baseUrl) => {
      const statusRes = await fetch(`${baseUrl}/api/collab/status`);
      assert.equal(statusRes.status, 200);
      const statusBody = (await statusRes.json()) as { configured: boolean };
      assert.equal(statusBody.configured, false);

      const createRes = await fetch(`${baseUrl}/api/shares/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docId: 'doc_test123', docTitle: 'Test' }),
      });
      assert.equal(createRes.status, 503);

      const authRes = await fetch(`${baseUrl}/api/liveblocks-auth`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: 'nabin-word:doc_test123-v1', token: 'abc' }),
      });
      assert.equal(authRes.status, 503);

      const missingRes = await fetch(`${baseUrl}/api/does-not-exist`);
      assert.equal(missingRes.status, 404);
      const missingType = missingRes.headers.get('content-type') || '';
      assert.ok(missingType.includes('application/json'));
    });
  });

  // 4. Full server-side View vs Edit enforcement + revoke rotation
  await test('API enforces server-side read-only for viewers, room binding, and revocation', async () => {
    const capturedPermissions: Array<{ room: string; role: string; permissions: readonly string[] }> = [];
    const testSecret = 'test-only-placeholder-not-live-key';

    await withServer(
      {
        secretKey: testSecret,
        authorizeOverride: async ({ room, role, permissions }) => {
          capturedPermissions.push({ room, role, permissions });
          return { status: 200, body: JSON.stringify({ token: 'mock-lb-jwt' }) };
        },
      },
      async (baseUrl) => {
        const statusRes = await fetch(`${baseUrl}/api/collab/status`);
        const statusText = await statusRes.text();
        assert.equal(statusRes.status, 200);
        assert.equal(JSON.parse(statusText).configured, true);
        assert.ok(!statusText.includes(testSecret), 'status must never leak secret key');

        // Invalid docId rejected
        const badDoc = await fetch(`${baseUrl}/api/shares/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docId: '../bad/id', docTitle: 'Bad' }),
        });
        assert.equal(badDoc.status, 400);

        // Create view + edit links
        const createRes = await fetch(`${baseUrl}/api/shares/create`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ docId: 'doc_word_01', docTitle: 'Notes' }),
        });
        assert.equal(createRes.status, 200);
        const created = (await createRes.json()) as {
          roomId: string;
          version: number;
          viewToken: string;
          editToken: string;
        };

        // Viewer gets *:read ONLY
        const viewAuth = await fetch(`${baseUrl}/api/liveblocks-auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room: created.roomId,
            token: created.viewToken,
            displayName: 'Sita',
          }),
        });
        assert.equal(viewAuth.status, 200);
        assert.deepEqual(capturedPermissions.at(-1)?.permissions, ['*:read']);

        // Editor gets *:write
        const editAuth = await fetch(`${baseUrl}/api/liveblocks-auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room: created.roomId,
            token: created.editToken,
            displayName: 'Nabin',
          }),
        });
        assert.equal(editAuth.status, 200);
        assert.deepEqual(capturedPermissions.at(-1)?.permissions, ['*:write']);

        // Cross-room hijacking rejected
        const wrongRoom = await fetch(`${baseUrl}/api/liveblocks-auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            room: 'nabin-word:other_doc-v1',
            token: created.editToken,
          }),
        });
        assert.equal(wrongRoom.status, 403);

        // Missing token rejected
        const noTok = await fetch(`${baseUrl}/api/liveblocks-auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room: created.roomId }),
        });
        assert.equal(noTok.status, 401);

        // Viewer cannot revoke links
        const viewerRevoke = await fetch(`${baseUrl}/api/shares/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: created.viewToken }),
        });
        assert.equal(viewerRevoke.status, 403);

        // Editor revokes -> rotates room version and invalidates old tokens
        const editorRevoke = await fetch(`${baseUrl}/api/shares/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: created.editToken }),
        });
        assert.equal(editorRevoke.status, 200);
        const rotated = (await editorRevoke.json()) as {
          version: number;
          roomId: string;
          viewToken: string;
          editToken: string;
        };
        assert.equal(rotated.version, 2);
        assert.notEqual(rotated.roomId, created.roomId);

        const oldViewVerify = await fetch(
          `${baseUrl}/api/shares/verify?token=${encodeURIComponent(created.viewToken)}`
        );
        assert.equal(oldViewVerify.status, 401);

        const oldEditAuth = await fetch(`${baseUrl}/api/liveblocks-auth`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room: created.roomId, token: created.editToken }),
        });
        assert.equal(oldEditAuth.status, 401);

        const newViewVerify = await fetch(
          `${baseUrl}/api/shares/verify?token=${encodeURIComponent(rotated.viewToken)}`
        );
        assert.equal(newViewVerify.status, 200);
      }
    );
  });

  // 5. Static security & architecture checks
  await test('No hardcoded secrets, no client secret UI, SW skips /api/, Yjs offline wired', () => {
    const root = process.cwd();
    const filesToScan = [
      'src/lib/collabClient.ts',
      'src/components/WordShareModal.tsx',
      'src/components/studios/WordStudio.tsx',
      'src/App.tsx',
      'server.ts',
      'server/shareTokens.ts',
      '.env.example',
    ];
    for (const rel of filesToScan) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.ok(!/sk_(prod|dev)_[A-Za-z0-9]{10,}/.test(content), `Secret found in ${rel}`);
      assert.ok(!content.includes('VITE_LIVEBLOCKS'), `Client-exposed env var in ${rel}`);
    }

    const modalSrc = fs.readFileSync(path.join(root, 'src/components/WordShareModal.tsx'), 'utf8');
    assert.ok(!modalSrc.includes('type="password"'), 'Share modal must not ask for secret keys');

    const swSrc = fs.readFileSync(path.join(root, 'public/sw.js'), 'utf8');
    assert.ok(swSrc.includes("p.startsWith('/api/')"), 'Service Worker must bypass /api/');

    const wordSrc = fs.readFileSync(path.join(root, 'src/components/studios/WordStudio.tsx'), 'utf8');
    assert.ok(wordSrc.includes('undoRedo: false'), 'StarterKit undoRedo must be disabled during Yjs collab');
    assert.ok(wordSrc.includes('Collaboration.configure'), 'WordStudio must wire TipTap Collaboration');

    const clientSrc = fs.readFileSync(path.join(root, 'src/lib/collabClient.ts'), 'utf8');
    assert.ok(clientSrc.includes('IndexeddbPersistence'), 'collabClient must persist edits offline via y-indexeddb');
  });

  console.log(`\nALL ${passed} SHARING TESTS PASSED`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
