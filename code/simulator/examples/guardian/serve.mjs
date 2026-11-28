import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWardDepthSource } from '../../ward-depth-source.js';

const example = new URL('./', import.meta.url), dist = new URL('../../dist/', import.meta.url);
const publicFiles = new Set(['index.html', 'example.js', 'example.css', 'family.html', 'family.js', 'block-osm.json', 'block-dem.json']);
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const escapeHtml = s => s.replaceAll('&','&amp;').replaceAll('"','&quot;').replaceAll('<','&lt;').replaceAll('>','&gt;');

// Isolated, loopback-only example. The production family relay owns its authenticated route.
export async function createExampleServer({ appId = '', distRoot = dist } = {}) {
  const samples = JSON.parse(await readFile(new URL('scenario.json', example), 'utf8'));
  const counts = new Map(), feed = createWardDepthSource();
  let current, revision = 0;
  function select(id) {
    const isVariant = id === 'range' || id === 'fraction';
    if (!isVariant && !['outlook','warning','danger','geoje'].includes(id)) return false;
    if (id === current?.stage) return true;
    const risk = structuredClone(samples[isVariant ? 'danger' : id]);
    if (id === 'range') Object.assign(risk, { quality:'range_only', depth_cm:null, depth_range_cm:[40,60] });
    if (id === 'fraction') risk.depth_cm = 12.5;
    const key = risk.frame_key, site = samples.sites.find(s => s.site_id === key.site_id);
    key.frame_revision = (counts.get(site.site_id) ?? 0) + 1;
    counts.set(site.site_id, key.frame_revision);
    const state = { demo_id:key.demo_id, revision:++revision, environment_mode:'scenario', ward_location:site, risk,
      environment:{ site_id:site.site_id, data_mode:'fixture', scenario_id:key.scenario_id,
        simulated_at:key.valid_at ?? samples.danger.frame_key.valid_at } };
    feed.selectLocation(site.site_id);
    if (!feed.setFrame(state, feed.beginUpdate(key))) throw new Error('Invalid example scenario');
    current = { stage:id, state };
    return true;
  }
  select('outlook');

  return createServer(async (req, res) => {
    function send(code, value, type = 'text/plain') {
      res.writeHead(code, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff' });
      res.end(value);
    }
    const json = value => send(200, JSON.stringify(value), 'application/json');
    try {
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'POST' && path.startsWith('/example-api/stage/')) {
        if (req.headers['sec-fetch-site'] === 'cross-site' ||
            req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) return send(403, 'Forbidden');
        if (!select(path.slice('/example-api/stage/'.length))) return send(400, 'Unknown example stage');
        return json(current);
      }
      if (req.method !== 'GET') return send(405, 'Method not allowed');
      if (path === '/example-api/ward-depth') return json(feed.read());
      if (path === '/example-api/scene') return json(current);
      if (path === '/') { res.writeHead(302, { Location:'/examples/guardian/' }); return res.end(); }
      const filename = path.slice('/examples/guardian/'.length) || 'index.html';
      if (path.startsWith('/examples/guardian/') && publicFiles.has(filename)) {
        let body = await readFile(new URL(filename, example));
        if (filename === 'index.html') body = body.toString('utf8').replace('content="__MAP_APP_ID__"', () => 'content="' + escapeHtml(appId) + '"');
        return send(200, body, mime[extname(filename)]);
      }
      if (/^\/dist\/(?:naver-flood-map\.js|guardian-scene\.js|guardian-chunks\/[\w-]+\.js)$/.test(path)) {
        return send(200, await readFile(new URL(path.slice(6), distRoot)), mime['.js']);
      }
      return send(404, 'Not found');
    } catch (error) {
      return send(error.code === 'ENOENT' ? 404 : 500, 'Example request failed');
    }
  }).on('close', () => feed.dispose());
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = await createExampleServer({ appId: process.env.BEOMRAM_NAVER_MAP_KEY_ID ?? '' });
  server.listen(4173, '127.0.0.1', () => console.log('T09 · http://127.0.0.1:4173/examples/guardian/'));
}
