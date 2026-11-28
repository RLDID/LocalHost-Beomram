import { mountNaverFloodMap } from '../../dist/naver-flood-map.js';

const get = id => document.getElementById(id);
const choice = get('stage'), play = get('play'), notice = get('notice');
const queryError = '시나리오를 조회할 수 없습니다.';
const id = document.querySelector('meta[name="beomram-naver-map-id"]').content;
const view = mountNaverFloodMap({ container:get('map'), person:get('person'), appId:id === '__MAP_APP_ID__' ? '' : id });
let currentSite, geometry, geometryRequest, timer, poll, request, suspended = false;
let changes = Promise.resolve();
async function json(url, options) {
  const response = await fetch(url, { cache:'no-store', ...options });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return response.json();
}
async function applyGeometry(siteId) {
  const credit = document.querySelector('.map-credit');
  credit.hidden = true;
  if (siteId !== 'haeundae-hotel') return;
  try {
    if (!geometry) {
      geometryRequest ??= Promise.all([json('./block-dem.json'), json('./block-osm.json')]);
      const [terrain, osm] = await geometryRequest;
      geometry = { site_id:siteId, terrain, roads:osm.roads, buildings:osm.buildings };
    }
    if (view.setGeometry(geometry)) credit.hidden = false;
  } catch {
    geometryRequest = null;
    if (currentSite === siteId) notice.textContent = '한 블록의 지형·건물을 읽을 수 없습니다.';
  }
}
function show({ state, stage }) {
  if (suspended || !view.setFrame(state)) return;
  choice.value = stage;
  choice.disabled = play.disabled = false;
  if (currentSite !== state.ward_location.site_id) {
    currentSite = state.ward_location.site_id;
    void applyGeometry(currentSite);
  }
}
async function update() {
  const controller = request = new AbortController();
  try {
    const state = await json('/example-api/scene', { signal:controller.signal });
    if (request !== controller) return;
    if (notice.textContent === queryError) notice.textContent = '';
    show(state);
  } catch {
    if (!controller.signal.aborted) notice.textContent = queryError;
  } finally {
    if (request === controller && !suspended) poll = setTimeout(update, 1000);
  }
}
function choose(stage) {
  // Keep operator clicks in order. The frame receiver also rejects older poll responses.
  changes = changes.then(async () => {
    if (suspended) return;
    try {
      const snapshot = await json('/example-api/stage/' + encodeURIComponent(stage), { method:'POST' });
      notice.textContent = '';
      show(snapshot);
    } catch { notice.textContent = '시나리오를 변경할 수 없습니다.'; }
  });
}
function stop() {
  clearInterval(timer);
  timer = null;
  play.textContent = '0 → 10 → 40 cm 재생';
}
choice.addEventListener('change', () => { stop(); choose(choice.value); });
play.addEventListener('click', () => {
  if (timer) return stop();
  const steps = ['outlook','warning','danger'];
  let i = 0;
  choose(steps[i]);
  play.textContent = '재생 멈춤';
  timer = setInterval(() => {
    choose(steps[++i]);
    if (i === steps.length - 1) stop();
  }, 2000);
});
window.addEventListener('pagehide', e => {
  suspended = true;
  stop();
  clearTimeout(poll);
  request?.abort();
  request = null;
  if (!e.persisted) view.dispose();
});
window.addEventListener('pageshow', e => {
  if (e.persisted) { suspended = false; update(); }
});
update();
