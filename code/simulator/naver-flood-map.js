import { mountGuardianScene } from './guardian-scene.js';
import { acquireNaverMaps } from './naver-sdk.js';
import { initialMapZoom } from './map-zoom.js';

// NORMAL raster tiles have integer zoom levels, each doubling the projected map size.
const tileSteps = Math.floor(Math.log2(initialMapZoom));
const initialTileLevel = 18 + tileSteps;
const tileScale = initialMapZoom / (2 ** tileSteps);

const messages = {
  config: '네이버 일반지도 앱 ID를 설정해 주세요.',
  sdk: '네이버 지도 SDK를 불러올 수 없습니다.',
  auth: '네이버 지도 인증에 실패했습니다. 앱 ID와 등록된 웹 서비스 URL을 확인해 주세요.',
  timeout: '네이버 지도 SDK가 응답하지 않습니다.',
  loading: '네이버 일반지도를 불러오는 중입니다.',
  tiles: '네이버 일반지도 타일을 기다리는 중입니다.',
  tileTimeout: '네이버 일반지도 타일을 확인하지 못했습니다.'
};

/** The simulator owns the NORMAL map, its projection and registered-site overlays. */
export function mountNaverFloodMap({ container, person, appId, quality = 'auto' }) {
  const doc = container.ownerDocument, win = doc.defaultView;
  const root = doc.createElement('div');
  root.style.cssText = 'position:relative;width:100%;height:100%;isolation:isolate;';
  const base = doc.createElement('div'), layers = doc.createElement('div'), status = doc.createElement('p');
  base.style.cssText = 'position:absolute;inset:0;z-index:0;';
  base.style.zoom = String(tileScale);
  layers.style.cssText = 'position:absolute;inset:0;z-index:1;pointer-events:none;--beomram-legend-bottom:40px;';
  status.style.cssText = 'position:absolute;z-index:2;top:8px;left:8px;right:8px;margin:0;padding:6px 9px;color:#253e47;background:#fffffff5;border-radius:4px;font:13px/1.45 system-ui,sans-serif;pointer-events:none;';
  status.setAttribute('role', 'status');
  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.textContent = '지도 원위치';
  reset.style.cssText = 'position:absolute;z-index:2;right:8px;top:8px;';
  reset.addEventListener('click', resetCamera);
  root.append(base, layers, status, reset);
  container.append(root);

  let maps, map, bridge, sdk, location, transform, tileTimer;
  let disposed = false, failed = false;
  const listeners = [];

  function report(code) {
    if (disposed) return;
    root.dataset.mapState = code;
    status.textContent = messages[code] ?? '';
    status.hidden = !status.textContent;
    reset.hidden = code !== 'ready';
  }
  function project({ lat, lon }) {
    if (!transform) return null;
    const p = transform.projection.fromCoordToOffset(new maps.LatLng(lat, lon));
    return {
      x: transform.halfWidth + (p.x - transform.center.x) * tileScale,
      y: transform.halfHeight + (p.y - transform.center.y) * tileScale
    };
  }
  const view = mountGuardianScene({ map: layers, project, person, quality });
  function redraw() {
    transform = null;
    if (map && !failed) {
      try {
        const projection = map.getProjection();
        const center = projection?.fromCoordToOffset(map.getCenter());
        if (Number.isFinite(center?.x) && Number.isFinite(center?.y)) {
          transform = { projection, center, halfWidth: layers.clientWidth / 2, halfHeight: layers.clientHeight / 2 };
        }
      } catch { /* The SDK can temporarily withdraw the projection while changing map size. */ }
    }
    view.redrawMap();
  }

  function unavailable(code) {
    if (disposed || failed) return;
    failed = true;
    win.clearTimeout(tileTimer);
    transform = null;
    base.hidden = true;
    view.redrawMap();
    report(code);
  }
  function centerOnSite() {
    if (!maps || !location || disposed || failed) return;
    const center = new maps.LatLng(location.point.lat, location.point.lon);
    if (map) {
      map.setCenter(center);
      redraw();
      return;
    }
    map = new maps.Map(base, { center, zoom: initialTileLevel, mapTypeId: maps.MapTypeId.NORMAL, mapTypeControl: false });
    if (failed) return;
    report('tiles');
    class TerrainLayer extends maps.OverlayView {
      onAdd() {}
      draw() { redraw(); }
      onRemove() {}
    }
    bridge = new TerrainLayer();
    bridge.setMap(map);
    listeners.push(maps.Event.addListener(map, 'click', event => {
      const input = event.pointerEvent || event.originalEvent;
      const pointer = input?.changedTouches?.[0] || input;
      let coord = event.coord;
      if (transform && Number.isFinite(pointer?.clientX) && Number.isFinite(pointer?.clientY)) {
        const bounds = layers.getBoundingClientRect();
        if (bounds.width && bounds.height) {
          // Convert viewport pixels back to the same logical offsets used to draw the polygons.
          const dx = ((pointer.clientX - bounds.left) / bounds.width - 0.5) * layers.clientWidth;
          const dy = ((pointer.clientY - bounds.top) / bounds.height - 0.5) * layers.clientHeight;
          coord = transform.projection.fromOffsetToCoord(new maps.Point(
            transform.center.x + dx / tileScale, transform.center.y + dy / tileScale));
        }
      }
      if (coord) view.selectArea({ lat: coord.lat(), lon: coord.lng() });
    }));
    listeners.push(maps.Event.addListener(map, 'tilesloaded', () => {
      if (disposed || failed) return;
      win.clearTimeout(tileTimer);
      report('ready');
      redraw();
    }));
    tileTimer = win.setTimeout(() => { if (!failed) report('tileTimeout'); }, 15000);
    redraw();
  }
  function resize() {
    if (!map || failed || disposed || !base.clientWidth || !base.clientHeight) return;
    const size = map.getSize();
    if (size.width !== base.clientWidth || size.height !== base.clientHeight) {
      map.setSize(new maps.Size(base.clientWidth, base.clientHeight));
      redraw();
    }
  }
  function resetCamera() {
    if (!map || !location || disposed || failed) return;
    map.setZoom(initialTileLevel, false);
    centerOnSite();
  }
  const sizing = win.ResizeObserver && new win.ResizeObserver(resize);
  if (sizing) sizing.observe(root);
  else win.addEventListener('resize', resize);
  if (typeof appId === 'string' && appId.trim()) {
    report('loading');
    try {
      sdk = acquireNaverMaps(win, appId.trim(), unavailable);
      sdk.ready.then(provider => {
        if (disposed || failed) return;
        maps = provider;
        centerOnSite();
      }).catch(error => unavailable(Object.hasOwn(messages, error.message) ? error.message : 'sdk'));
    } catch { unavailable('config'); }
  } else unavailable('config');

  return {
    beginUpdate: view.beginUpdate,
    resetCamera,
    selectLocation(siteId) {
      if (disposed) return;
      location = null;
      view.selectLocation(siteId);
    },
    setFrame(snapshot, ticket) {
      if (!view.setState(snapshot, ticket)) return false;
      const next = snapshot.ward_location;
      const moved = !location || location.site_id !== next.site_id ||
        location.point.lat !== next.point.lat || location.point.lon !== next.point.lon;
      if (moved) {
        location = { site_id: next.site_id, point: { ...next.point } };
        try { centerOnSite(); } catch { unavailable('sdk'); }
      }
      return true;
    },
    setExtent: view.setExtent,
    setGeometry: view.setGeometry,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (sizing) sizing.disconnect();
      else win.removeEventListener('resize', resize);
      win.clearTimeout(tileTimer);
      for (const handle of listeners) maps.Event.removeListener(handle);
      bridge?.setMap(null);
      map?.destroy();
      sdk?.release();
      view.dispose();
      root.remove();
    }
  };
}
