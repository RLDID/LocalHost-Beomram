import fixture from '../fixtures/guardian-hotel.json' with { type: 'json' };
import * as v from './validation.js';

/** Read the published T09 source frame for the registered site and simulated UTC time. */
export function readGuardianFrame(store, { site_id, at, scenario_id }) {
  const site = fixture.sites.find((item) => item.site_id === site_id);
  v.assert(site, 'Unknown guardian demo site_id.');
  let time = v.timestamp(at, 'at');
  let selected;
  if (scenario_id !== undefined) {
    const prefix = site_id === 'haeundae-hotel' ? 'haeundae-care-' : 'geoje-care-';
    selected = fixture.frames.find((item) => prefix + item.phase === scenario_id);
    v.assert(selected, 'Unknown guardian scenario for this site.');
    if (Date.parse(time) > Date.parse(selected.valid_at)) time = selected.valid_at;
  }
  let frame = store.readPublishedFrameAt(fixture.run_id, site_id, 'fixture', time);
  if (selected && frame?.valid_at !== selected.valid_at) frame = null;
  return {
    site_id, point: { ...site.point }, data_mode: 'fixture',
    run_id: frame ? fixture.run_id : null,
    valid_at: frame?.valid_at ?? null,
    quality: frame?.quality ?? 'unavailable',
    depth_m: frame?.depth_m ?? null,
    depth_range_m: frame?.depth_range_m ?? null,
    extent: frame?.extent ?? null,
    reason: frame ? frame.reason ?? null : site.reason ?? '등록 지점과 시각에 공개된 시연 수심 프레임이 없습니다.',
  };
}
