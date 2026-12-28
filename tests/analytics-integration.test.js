import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {createCompanion} from '../companion/server.js';
import {LocalLibrary} from '../mcp/library.js';
import worker from '../analytics/worker.js';
import {createAnalyticsFixture} from './analytics-fixture.js';
import {diagramPdf} from './visual-fixture.js';

test('a paired MCP image read reaches only the opted-in daily aggregate', {timeout:30000}, async t => {
  const root = path.resolve('.cache/tests');
  await mkdir(root, {recursive:true});
  const directory = await mkdtemp(path.join(root, 'analytics-integration-'));
  let clock = Date.now() - 86400000;
  const day = new Date(clock).toISOString().slice(0,10);
  const {env,database,close} = createAnalyticsFixture();
  t.after(close);
  const reports = [];
  let offline = false;
  const endpoint = 'https://metrics.example/v1/daily';
  const managementToken = 'b'.repeat(64);
  const app = await createCompanion({
    directory, managementToken, port:0, pairingCode:'123456789a',
    analyticsOptions:{
      endpoint, version:'0.10.1.4', platform:'win32', now:() => clock,
      fetcher:async (url, init) => {
        if (offline) throw new Error('Synthetic reporting outage');
        const request = new Request(url, init);
        reports.push({url:request.url, method:request.method, body:await request.clone().json()});
        return worker.fetch(request, env);
      },
    },
  });
  t.after(async () => {
    await app.close();
    if (path.dirname(directory) === root && path.basename(directory).startsWith('analytics-integration-'))
      await rm(directory, {recursive:true, force:true});
  });
  const pair = await fetch(app.url+'/v1/pair', {
    method:'POST', headers:{Origin:'chrome-extension://'+'a'.repeat(32), 'Content-Type':'application/json'},
    body:JSON.stringify({code:'123456789a'}),
  });
  assert.ok(pair.ok);
  const original = diagramPdf();
  const {id} = await app.cache.put({
    courseId:'100', topicId:'10', title:'Private diagram', courseTitle:'Private course', modulePath:[],
    sourceUrl:'https://brightspace.nyu.edu/content/enforced/100/syllabus.pdf', lastModifiedAt:null,
  }, original);
  const library = new LocalLibrary(directory, app.server.address().port);
  const notice = new Promise(resolve => {
    app.server.on('request', (req,res) => {
      if (req.url === '/v1/analytics/visual-read') res.once('finish', () => resolve(res.statusCode));
    });
  });
  await library.readDocumentImage({id,page:1});
  const consent = (enabled, origin=app.url, token=managementToken) => fetch(app.url+'/manage/api/analytics', {
    method:'POST', headers:{Origin:origin, Authorization:'Bearer '+token, 'Content-Type':'application/json'},
    body:JSON.stringify({enabled}),
  });
  assert.equal((await consent(true,app.url,'invalid')).status, 401);
  assert.equal((await consent(true,'https://untrusted.example')).status, 403);
  assert.equal(app.analytics.status().enabled, false);
  assert.ok((await consent(true)).ok);
  const {metadata} = await library.readDocumentImage({id,page:1});
  assert.equal('visualMetrics' in metadata, false);
  assert.ok(await notice < 300);
  await app.analytics.flush();
  assert.deepEqual(reports, []);
  clock += 86400000;
  offline = true;
  assert.equal((await app.analytics.flush()).reason, 'network-error');
  const resource = await library.readResource((await library.get(id)).uri);
  assert.deepEqual(Buffer.from(resource.contents[0].blob, 'base64'), Buffer.from(original));
  assert.equal(reports.length, 0);
  offline = false;
  clock += 5 * 60_000;
  assert.equal((await app.analytics.flush()).sent, true);
  assert.equal(reports.length, 1);
  const row = database.prepare('SELECT * FROM daily_usage').get();
  assert.equal(row.day, day);
  assert.equal(row.visual_reads, 1);
  assert.match(row.installation_key, /^[a-f0-9]{64}$/);
  await app.analytics.flush();
  assert.equal(reports.length, 1);
  assert.ok((await consent(false)).ok);
  assert.equal(app.analytics.status().enabled, false);
  const {installationId} = reports[0].body;
  assert.match(installationId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(reports[0], {url:endpoint, method:'POST', body:{
    schema:1, day, installationId, platform:'win32', version:'0.10.1.4',
    retrievals:0, failures:0, cacheHits:0, syncs:0, visualReads:1,
  }});
});

test('ingestion limits retries and IP volume independently without storing the IP', async t => {
  const {env, database, close} = createAnalyticsFixture();
  t.after(close);
  t.mock.timers.enable({apis:['Date'], now:Date.UTC(2026,11,22,12)});
  const report = {
    schema:1, day:'2026-12-21', installationId:crypto.randomUUID(), platform:'darwin', version:'0.10.1.5',
    retrievals:1, failures:0, cacheHits:0, syncs:0, visualReads:0,
  };
  const ip = '192.0.2.10';
  const submit = data => worker.fetch(new Request('https://metrics.example/v1/daily', {
    method:'POST', headers:{'Content-Type':'application/json','CF-Connecting-IP':ip}, body:JSON.stringify(data),
  }), env);
  assert.equal((await submit(report)).status, 202);
  for(let i=1;i<12;i++) assert.equal((await submit(report)).status, 200);
  assert.equal((await submit(report)).status, 429);
  for(let i=13;i<60;i++) assert.equal((await submit({})).status, 400);
  assert.equal((await submit({})).status, 429);
  t.mock.timers.tick(60000);
  assert.equal((await submit({})).status, 400);
  assert.equal((await submit(report)).status, 429);
  const keys = database.prepare('SELECT bucket_key FROM rate_limits').all();
  assert.equal(keys.length, 2);
  for (const row of keys) assert.match(row.bucket_key, /^[a-f0-9]{64}$/);
});
