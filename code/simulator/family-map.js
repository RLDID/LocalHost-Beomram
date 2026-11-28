import { sameFamilyPoint } from './family-scene-input.js';
import { inOperatorBounds, loadOperatorGeometry, operatorGeometryPath, operatorRegistration, operatorSite } from './operator-world-data.js';

// A coordinate selects a point in a known dataset. The family's GPS never becomes
// the datum for the synthetic district water field.
export function createFamilyMap(viewport, quality, { status, inspection }) {
  let request = null, view = null, pack = null, latest = null, anchor = null;
  let preset = 'overview', focusedPoint = null, mode = 'inactive';
  function releaseView() {
    request?.abort(); request = null;
    view?.dispose(); view = null;
    viewport.replaceChildren();
    anchor = focusedPoint = null;
  }
  function setMode(next) {
    mode = next;
    status(next, next === 'webgl' || next === 'flat' ? pack.source : null);
  }
  function coordinatesOnly() {
    releaseView();
    setMode(latest?.point ? 'point' : 'unavailable');
    inspection(null);
  }
  function render() {
    if (!latest || !view) return;
    const {frame, point} = latest;
    view.render(frame);
    view.setInspectionPoint(sameFamilyPoint(frame.location.point, point) ? null : point);
    if (!sameFamilyPoint(focusedPoint, point)) {
      view.setViewpoint(preset);
      focusedPoint = point;
    }
    inspection(view.getInspection());
  }
  async function open(pending) {
    try {
      const data = pack ?? await loadOperatorGeometry(operatorGeometryPath, pending.signal);
      if (pending.signal.aborted) return;
      pack = data;
      const {geometry} = data;
      const inside = point => inOperatorBounds(point, geometry.terrain.bounds);
      if (!inside(latest.point)) { coordinatesOnly(); return; }
      if (!inside(anchor.origin)) {
        // The packaged fallback may cover this GPS but not the source of the forecast.
        update(latest.source, latest.point, latest.direct);
        return;
      }
      const options = { geometry, origin:anchor.origin, frameSiteId:anchor.site, districtEnabled:anchor.district, compact:true, quality };
      async function flat() {
        const { mountOperatorFlat } = await import('./operator-world-flat.js');
        if (pending.signal.aborted || mode === 'flat') return;
        view?.dispose();
        viewport.replaceChildren();
        focusedPoint = null;
        view = mountOperatorFlat(viewport, options);
        setMode('flat');
        render();
      }
      try {
        const { mountOperatorCity } = await import('./operator-city.js');
        if (pending.signal.aborted) return;
        view = mountOperatorCity(viewport, { ...options, onUnavailable: () => {
          void flat().catch(() => { if (!pending.signal.aborted) coordinatesOnly(); });
        } });
        setMode('webgl');
        render();
      } catch { await flat(); }
    } catch {
      if (!pending.signal.aborted) coordinatesOnly();
    }
  }
  function update(source, point, direct) {
    const site = source.location.site_id, bounds = pack?.geometry.terrain.bounds;
    const localSource = inOperatorBounds(source.location.point,bounds);
    const origin = localSource ? source.location.point : point;
    // Terrain can exist at this GPS even when the source belongs to another city.
    // Send the renderer an empty frame at the GPS, so no point value or polygons are transplanted.
    const frame = localSource ? source : { ...source, location:{...source.location,point},
      quality:'unavailable', depthCm:null, rangeCm:null, extent:null, rainMm:null, simulatedAt:null, time:null,
      key:{...source.key,run_id:null,valid_at:null}, reason:'이 위치의 수심 자료가 없습니다.' };
    latest = { source, direct, frame, point };
    if (!inOperatorBounds(point,bounds)) { coordinatesOnly(); return; }
    const district = localSource && !direct && site === operatorSite && sameFamilyPoint(origin,operatorRegistration);
    if (anchor?.site === site && anchor.district === district && sameFamilyPoint(anchor.origin,origin)) { render(); return; }
    releaseView();
    anchor = { origin, site, district };
    request = new AbortController();
    setMode('loading');
    void open(request);
  }
  return {
    update,
    setViewpoint(next) {
      preset = next;
      view?.setViewpoint(next);
    },
    suspend() { releaseView(); pack = latest = null; setMode('inactive'); }
  };
}
