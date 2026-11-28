import { createGuardianFrames } from './guardian-state.js';

export function validFamilyPoint(point) {
  return Number.isFinite(point?.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point?.lon) && Math.abs(point.lon) <= 180;
}

export function sameFamilyPoint(a, b) {
  return a === b || Boolean(a && b && Math.abs(a.lat-b.lat) < 1e-7 && Math.abs(a.lon-b.lon) < 1e-7);
}

export function familyProfile(input = {}) {
  if (!input || typeof input !== 'object') return null;
  const { avatar = 'elderly-female', heightCm = 170, samplePoint, locationLabel } = input;
  if (!['adult-male','elderly-female'].includes(avatar) || !Number.isFinite(heightCm) || heightCm < 80 || heightCm > 220 ||
      (samplePoint != null && !validFamilyPoint(samplePoint))) return null;
  return { avatar, heightCm, samplePoint: samplePoint == null ? samplePoint : { ...samplePoint },
    locationLabel: typeof locationLabel === 'string' ? locationLabel.trim() : '' };
}

// Home and ward responses may share a global revision while identifying different sites.
// Each site uses the relay's existing frame/clock ordering rules. A retired demo stays retired.
export function createFamilyFeed() {
  const sites = new Map(), retired = new Set();
  let demo, environmentMode, latestRevision = -1;
  function clearSites() {
    for (const site of sites.values()) site.feed.dispose();
    sites.clear();
  }
  return {
    accept(state) {
      const id = state?.demo_id, siteId = state?.ward_location?.site_id;
      const mode = state?.environment_mode === 'scenario' ? 'scenario' : 'current';
      if (!id || !siteId || retired.has(id) ||
          (id === demo && state.revision != null && state.revision < latestRevision)) return null;
      if (id === demo && mode !== environmentMode && latestRevision >= 0 &&
          (state.revision == null || state.revision <= latestRevision)) return null;
      // Home and the registered person can use the same district run at different coordinates.
      const point = state.ward_sample?.point ?? state.ward_location.point;
      const siteKey = siteId + ':' + point?.lat + ':' + point?.lon;
      let stream = id === demo ? sites.get(siteKey) : null;
      if (!stream) {
        const record = { frame:null };
        record.feed = createGuardianFrames(frame => { record.frame = frame; });
        stream = record;
      }
      if (!stream.feed.setState(state)) return null;
      if (id !== demo) {
        if (demo !== undefined) retired.add(demo);
        clearSites();
        demo = id;
        latestRevision = -1;
      }
      sites.set(siteKey,stream);
      environmentMode = mode;
      if (state.revision != null) latestRevision = state.revision;
      return stream.frame;
    },
    dispose() { clearSites(); retired.clear(); }
  };
}

export function directFamilyFrame(input, revision) {
  const location = input?.location;
  if (!location || (location.point !== null && !validFamilyPoint(location.point)) ||
      (input.dataMode !== undefined && input.dataMode !== 'live' && input.dataMode !== 'fixture')) return null;
  const nonnegative = n => Number.isFinite(n) && n >= 0;
  const range = input.depthRangeCm;
  const single = nonnegative(input.depthCm) && range == null;
  const interval = input.depthCm == null && Array.isArray(range) && range.length === 2 &&
    range.every(nonnegative) && range[0] <= range[1];
  const siteId = location.siteId || 'family-point';
  // A caller-supplied point reading has no areal forecast run behind it.
  return {
    location: { site_id:siteId, label:location.label || '현재 위치', point:location.point && {...location.point} },
    key: {demo_id:'family-point', site_id:siteId, scenario_id:'point', run_id:null, valid_at:null, frame_revision:revision},
    time:null, simulatedAt:null, rainMm:null, mode:input.dataMode ?? 'live', extent:null,
    quality:single ? 'estimated' : interval ? 'range_only' : 'unavailable',
    depthCm:single ? input.depthCm : null, rangeCm:interval ? [...range] : null,
    reason:single || interval ? null : input.reason || '이 위치의 수심 자료가 없습니다.'
  };
}

export function initialReading(frame, target, direct) {
  if (frame.environmentMode === 'current') {
    return { point:target && {...target}, kind:'unknown', source:'unavailable',
      quality:'unavailable', depthCm:null, rangeCm:null, reason:frame.reason,
      groundM:null, runId:null, validAt:null };
  }
  const atSource = Boolean(target) && sameFamilyPoint(frame.location.point,target);
  return { point:target && {...target}, kind:'unknown',
    source:atSource ? (direct ? 'provided' : 'registered') : 'unavailable',
    quality:atSource ? frame.quality : 'unavailable', depthCm:atSource ? frame.depthCm : null,
    rangeCm:atSource && frame.rangeCm ? [...frame.rangeCm] : null,
    reason:atSource ? frame.reason : !target ? '위치 미확인' : '이 위치의 수심 자료가 없습니다.',
    groundM:null, runId:frame.key.run_id, validAt:frame.key.valid_at };
}
