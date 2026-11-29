import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { config, decodeUrn, urnify } from '../src/config.js';
import {
  _setAuthClientForTest,
  clearTokenCache,
  getTwoLeggedToken,
} from '../src/services/apsAuth.js';
import { parseManifestDerivatives } from '../src/services/apsDerivatives.js';
import {
  closeModelStore,
  deleteStoredModel,
  findModelByHash,
  findModelByUrn,
  initModelStore,
  listStoredModels,
  updateModelStatus,
  upsertModel,
} from '../src/services/modelStore.js';
import {
  createShareToken,
  inspectShareToken,
  verifyShareToken,
} from '../src/services/shareService.js';
import { buildXlsxBuffer, sanitizeSheetName } from '../src/services/xlsxBuilder.js';

function startTestServer() {
  const app = createApp({ dbPath: ':memory:' });
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

test('urnify and decodeUrn perform lossless URL-safe base64 round-trip', () => {
  const raw = 'urn:adsk.objects:os.object:my-bucket/Sub Folder/Model+v1.rvt';
  const encoded = urnify(raw);
  assert.ok(!encoded.includes('+'));
  assert.ok(!encoded.includes('/'));
  assert.ok(!encoded.includes('='));
  assert.equal(decodeUrn(encoded), raw);
});

test('modelStore persists converted models, deduplicates by hash, and updates status', () => {
  initModelStore(':memory:');
  try {
    const urn = urnify('urn:adsk.objects:os.object:transient/test.rvt');
    const created = upsertModel({
      urn,
      objectKey: '1700000-test.rvt',
      name: 'test.rvt',
      size: 123456,
      fileHash: 'sha256:abc123',
      status: 'inprogress',
      progress: '25%',
      bucketPolicy: 'transient',
      ossExpiresAt: Date.now() + 86400000,
    });

    assert.equal(created.urn, urn);
    assert.equal(created.status, 'inprogress');
    assert.equal(created.fileHash, 'sha256:abc123');

    const updated = updateModelStatus(urn, {
      status: 'preview',
      progress: 'complete',
      quality: 'preview',
      preview: { status: 'success' },
      optimized: { status: 'inprogress' },
      hasThumbnail: true,
    });
    assert.equal(updated.status, 'preview');
    assert.equal(updated.quality, 'preview');
    assert.equal(updated.previewStatus, 'success');
    assert.equal(updated.optimizedStatus, 'inprogress');
    assert.equal(updated.hasThumbnail, true);

    const upgraded = updateModelStatus(urn, {
      status: 'success',
      progress: 'complete',
      quality: 'optimized',
      preview: { status: 'success' },
      optimized: { status: 'success' },
      hasThumbnail: true,
    });
    assert.equal(upgraded.status, 'success');
    assert.equal(upgraded.quality, 'optimized');

    const byHash = findModelByHash('sha256:abc123');
    assert.ok(byHash);
    assert.equal(byHash.urn, urn);

    const driveUrn = urnify('urn:adsk.objects:os.object:transient/drive-model.ifc');
    upsertModel({
      urn: driveUrn,
      objectKey: '1700001-drive-model.ifc',
      name: 'drive-model.ifc',
      size: 98765,
      fileHash: 'gdrive-md5:0123456789abcdef',
      status: 'success',
      progress: 'complete',
      bucketPolicy: 'transient',
    });
    assert.equal(findModelByHash('gdrive-md5:0123456789abcdef')?.urn, driveUrn);

    assert.equal(listStoredModels().length, 2);
    assert.equal(deleteStoredModel(driveUrn), true);
    assert.equal(deleteStoredModel(urn), true);
    assert.equal(findModelByUrn(urn), null);
  } finally {
    closeModelStore();
  }
});

test('parseManifestDerivatives separates Stage 1 SVF preview from Stage 2 SVF2 optimized status', () => {
  const empty = parseManifestDerivatives(null);
  assert.equal(empty.quality, 'none');
  assert.equal(empty.status, 'n/a');

  const previewInProgress = parseManifestDerivatives({
    status: 'inprogress',
    progress: '40%',
    hasThumbnail: 'false',
    derivatives: [{ outputType: 'svf', status: 'inprogress', progress: '40%' }],
  });
  assert.equal(previewInProgress.quality, 'none');
  assert.equal(previewInProgress.status, 'inprogress');
  assert.equal(previewInProgress.preview.status, 'inprogress');
  assert.equal(previewInProgress.optimized.status, 'n/a');

  const previewReadyOptimizing = parseManifestDerivatives({
    status: 'inprogress',
    progress: '55%',
    hasThumbnail: 'true',
    derivatives: [
      { outputType: 'svf', status: 'success', progress: 'complete' },
      { outputType: 'svf2', status: 'inprogress', progress: '55%' },
    ],
  });
  assert.equal(previewReadyOptimizing.quality, 'preview');
  assert.equal(previewReadyOptimizing.status, 'preview');
  assert.equal(previewReadyOptimizing.preview.status, 'success');
  assert.equal(previewReadyOptimizing.optimized.status, 'inprogress');
  assert.equal(previewReadyOptimizing.optimized.progress, '55%');

  const optimizedReady = parseManifestDerivatives({
    status: 'success',
    progress: 'complete',
    hasThumbnail: 'true',
    derivatives: [
      { outputType: 'svf', status: 'success', progress: 'complete' },
      { outputType: 'svf2', status: 'success', progress: 'complete' },
    ],
  });
  assert.equal(optimizedReady.quality, 'optimized');
  assert.equal(optimizedReady.status, 'success');
  assert.equal(optimizedReady.optimized.status, 'success');
});

test('shareService handles open and password-protected JWT share links', async () => {
  const sampleUrn = urnify('urn:adsk.objects:os.object:demo/sample.rvt');

  const openToken = await createShareToken({
    urn: sampleUrn,
    name: 'Open Model.rvt',
    expiresIn: '1h',
  });
  const inspectedOpen = await inspectShareToken(openToken);
  assert.equal(inspectedOpen.valid, true);
  assert.equal(inspectedOpen.passwordProtected, false);
  assert.equal(inspectedOpen.urn, sampleUrn);

  const lockedToken = await createShareToken({
    urn: sampleUrn,
    name: 'Protected Model.rvt',
    password: 'secret-password',
    expiresIn: '24h',
  });
  const inspectedLocked = await inspectShareToken(lockedToken);
  assert.equal(inspectedLocked.valid, true);
  assert.equal(inspectedLocked.passwordProtected, true);
  assert.equal(inspectedLocked.urn, undefined);

  await assert.rejects(() => verifyShareToken(lockedToken, ''), { code: 'PASSWORD_REQUIRED' });
  await assert.rejects(() => verifyShareToken(lockedToken, 'wrong-pass'), {
    code: 'INVALID_PASSWORD',
  });

  const unlocked = await verifyShareToken(lockedToken, 'secret-password');
  assert.equal(unlocked.urn, sampleUrn);
  assert.equal(unlocked.name, 'Protected Model.rvt');

  await assert.rejects(() => inspectShareToken(`${lockedToken}tamper`), {
    code: 'INVALID_SHARE_TOKEN',
  });
});

test('getTwoLeggedToken caches tokens and deduplicates concurrent requests', async () => {
  const prevConfigured = config.isConfigured;
  const prevId = config.aps.clientId;
  const prevSecret = config.aps.clientSecret;

  let calls = 0;
  config.isConfigured = true;
  config.aps.clientId = 'test-client-id';
  config.aps.clientSecret = 'test-client-secret';
  clearTokenCache();

  _setAuthClientForTest({
    async getTwoLeggedToken(_id, _secret, scopes) {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return {
        access_token: `tok-${calls}-${scopes.join(',')}`,
        expires_in: 3600,
        token_type: 'Bearer',
      };
    },
  });

  try {
    const [a, b, c] = await Promise.all([
      getTwoLeggedToken(['viewables:read']),
      getTwoLeggedToken(['viewables:read']),
      getTwoLeggedToken(['viewables:read']),
    ]);
    assert.equal(calls, 1);
    assert.equal(a.access_token, b.access_token);
    assert.equal(b.access_token, c.access_token);

    const d = await getTwoLeggedToken(['viewables:read']);
    assert.equal(calls, 1);
    assert.equal(d.access_token, a.access_token);

    await getTwoLeggedToken(['data:read']);
    assert.equal(calls, 2);
  } finally {
    clearTokenCache();
    config.isConfigured = prevConfigured;
    config.aps.clientId = prevId;
    config.aps.clientSecret = prevSecret;
  }
});

test('HTTP endpoints serve pages, local DB models, hash deduplication cache, and share flow', async () => {
  const { server, baseUrl } = await startTestServer();
  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.bucketPolicy, 'transient');

    const configRes = await fetch(`${baseUrl}/api/config`);
    assert.equal(configRes.status, 200);
    const cfg = await configRes.json();
    assert.equal(cfg.viewerEnv, 'AutodeskProduction2');
    assert.equal(cfg.bucketPolicy, 'transient');
    assert.equal(typeof cfg.googleEnabled, 'boolean');

    // Seed local SQLite DB with an already-converted SVF2 model
    const cachedUrn = urnify('urn:adsk.objects:os.object:transient/cached-building.rvt');
    upsertModel({
      urn: cachedUrn,
      objectKey: '1700000-cached-building.rvt',
      name: 'cached-building.rvt',
      size: 45000000,
      fileHash: 'sha256:deadbeef',
      status: 'success',
      progress: 'complete',
      hasThumbnail: true,
      bucketPolicy: 'transient',
    });

    // GET /api/models returns locally persisted SVF2 models even when OSS expired/unconfigured
    const modelsRes = await fetch(`${baseUrl}/api/models`);
    assert.equal(modelsRes.status, 200);
    const models = await modelsRes.json();
    assert.equal(models.length, 1);
    assert.equal(models[0].urn, cachedUrn);
    assert.equal(models[0].cachedInDb, true);

    // POST /api/models/upload/init hits hash cache without calling OSS
    const initCacheRes = await fetch(`${baseUrl}/api/models/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: 'cached-building.rvt',
        fileSize: 45000000,
        fileHash: 'sha256:deadbeef',
      }),
    });
    assert.equal(initCacheRes.status, 200);
    const initCacheBody = await initCacheRes.json();
    assert.equal(initCacheBody.cached, true);
    assert.equal(initCacheBody.model.urn, cachedUrn);

    for (const route of ['/', '/share']) {
      const res = await fetch(`${baseUrl}${route}`);
      assert.equal(res.status, 200, `Expected 200 for ${route}`);
      const html = await res.text();
      assert.match(html, /\/css\/app\.css/);
    }

    const removedStandaloneRes = await fetch(`${baseUrl}/standalone`);
    assert.equal(removedStandaloneRes.status, 404);

    const cssRes = await fetch(`${baseUrl}/css/app.css`);
    assert.equal(cssRes.status, 200);
    assert.ok((await cssRes.text()).length > 500);

    const chartRes = await fetch(`${baseUrl}/vendor/chart.js`);
    assert.equal(chartRes.status, 200);

    const profileRes = await fetch(`${baseUrl}/api/auth/profile`);
    assert.equal(profileRes.status, 200);
    assert.deepEqual(await profileRes.json(), { authenticated: false });

    const hubsRes = await fetch(`${baseUrl}/api/hubs`);
    assert.equal(hubsRes.status, 401);

    const googleProfileRes = await fetch(`${baseUrl}/api/google/profile`);
    assert.equal(googleProfileRes.status, 200);
    const googleProfile = await googleProfileRes.json();
    assert.equal(googleProfile.authenticated, false);
    assert.equal(typeof googleProfile.configured, 'boolean');

    const googleTreeRes = await fetch(`${baseUrl}/api/google/tree`);
    assert.equal(googleTreeRes.status, 401);

    const googleTranslateRes = await fetch(`${baseUrl}/api/google/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileId: 'abc' }),
    });
    assert.equal(googleTranslateRes.status, 401);

    const googleWorksheetRes = await fetch(`${baseUrl}/api/google/export-worksheet`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Building Worksheet',
        sheets: [{ name: 'Walls', columns: ['DbId', 'Name'], rows: [[1, 'Basic Wall']] }],
      }),
    });
    assert.equal(googleWorksheetRes.status, 401);

    const badXlsxRes = await fetch(`${baseUrl}/api/models/export-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sheets: [] }),
    });
    assert.equal(badXlsxRes.status, 400);

    const xlsxRes = await fetch(`${baseUrl}/api/models/export-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filename: 'House.rvt',
        sheets: [
          { name: 'Summary', columns: ['Category', 'Count'], rows: [['Walls', 2]] },
          { name: 'Walls', columns: ['DbId', 'Name'], rows: [[10, 'Basic Wall [1001]']] },
        ],
      }),
    });
    assert.equal(xlsxRes.status, 200);
    assert.equal(
      xlsxRes.headers.get('content-type'),
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    const xlsxBytes = Buffer.from(await xlsxRes.arrayBuffer());
    assert.equal(xlsxBytes.subarray(0, 2).toString('utf8'), 'PK');
    assert.ok(xlsxBytes.includes(Buffer.from('xl/worksheets/sheet2.xml')));

    // Full HTTP Share Flow
    const urn = urnify('urn:adsk.objects:os.object:test/house.rvt');
    const createRes = await fetch(`${baseUrl}/api/share`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        urn,
        name: 'House.rvt',
        password: 'mypassword',
        expiresIn: '1h',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = await createRes.json();

    const inspectRes = await fetch(
      `${baseUrl}/api/share/inspect?token=${encodeURIComponent(created.token)}`
    );
    assert.equal(inspectRes.status, 200);
    const inspected = await inspectRes.json();
    assert.equal(inspected.passwordProtected, true);
    assert.equal(inspected.urn, undefined);

    const badUnlock = await fetch(`${baseUrl}/api/share/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: created.token, password: 'wrong' }),
    });
    assert.equal(badUnlock.status, 401);

    const goodUnlock = await fetch(`${baseUrl}/api/share/unlock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: created.token, password: 'mypassword' }),
    });
    assert.equal(goodUnlock.status, 200);
    const unlocked = await goodUnlock.json();
    assert.equal(unlocked.urn, urn);
    assert.equal(unlocked.name, 'House.rvt');
  } finally {
    closeModelStore();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('buildXlsxBuffer and sanitizeSheetName produce valid multi-sheet OOXML zip buffers', () => {
  const used = new Set();
  assert.equal(sanitizeSheetName('Walls: Exterior / [1]', used), 'Walls_ Exterior _ _1_');
  assert.equal(sanitizeSheetName('Walls: Exterior / [1]', used), 'Walls_ Exterior _ _1_ (2)');
  const longName = sanitizeSheetName('Very Long Revit Structural Framing Category Name', used);
  assert.ok(longName.length <= 31);

  const zipBuf = buildXlsxBuffer([
    { name: 'Summary', columns: ['Metric', 'Value'], rows: [['Elements', 42]] },
    { name: 'Walls: Type A', columns: ['DbId', 'Name'], rows: [[12, 'Wall <Exterior> & "Main"']] },
  ]);

  assert.equal(zipBuf.subarray(0, 2).toString('utf8'), 'PK');
  assert.ok(zipBuf.includes(Buffer.from('[Content_Types].xml')));
  assert.ok(zipBuf.includes(Buffer.from('xl/workbook.xml')));
  assert.ok(zipBuf.includes(Buffer.from('xl/worksheets/sheet1.xml')));
  assert.ok(zipBuf.includes(Buffer.from('xl/worksheets/sheet2.xml')));
});
