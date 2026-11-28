import { createGuardianFrames } from './guardian-state.js';
import { mountGuardianPerson } from './guardian-person.js';
import { mountGuardianOverlay } from './guardian-overlay.js';
import { showCrossingReferenceZero } from './crossing-reference.js';
import { fitInsetToMap, personInsetBox } from './person-inset-layout.js';

/** Low-level simulator view. Its owner supplies scenario frames and the map projection. */
export function mountGuardianScene({ person, map, project, compact = false, quality = 'auto' }) {
  if (!person && !map) throw new TypeError('A person or map container is required');
  if (map && typeof project !== 'function') throw new TypeError('A map projection is required');
  const overlay = map ? mountGuardianOverlay(map, { project, quality }) : null;
  const insetStyle = map && person?.hasAttribute('data-person-inset') ? person.ownerDocument.createElement('style') : null;
  const releaseLayout = insetStyle ? fitInsetToMap(map, map, person) : null;
  if (insetStyle) {
    insetStyle.textContent = `[data-person-inset]:has(> [data-guardian-person]) { ${personInsetBox} }`;
    person.append(insetStyle);
  }
  const inset = Boolean(insetStyle || (map && person && person.ownerDocument.defaultView.getComputedStyle(person).position === 'absolute'));
  const portrait = person ? mountGuardianPerson(person, { compact: compact || inset, minimal: inset, quality }) : null;
  const frames = createGuardianFrames(frame => {
    portrait?.render(frame && { ...frame, referenceZero: showCrossingReferenceZero(frame) });
    overlay?.render(frame);
  });
  let disposed = false;
  return {
    beginUpdate: frames.beginUpdate,
    selectLocation: frames.selectLocation,
    setState: frames.setState,
    setExtent: frames.setExtent,
    setGeometry(data) {
      if (disposed || !overlay || !data || data.site_id !== frames.siteId) return false;
      return overlay.setGeometry(data);
    },
    redrawMap() { if (!disposed) overlay?.redraw(); },
    selectArea(point) { return disposed ? null : overlay?.selectPoint(point) ?? null; },
    dispose() {
      if (disposed) return;
      disposed = true;
      frames.dispose();
      portrait?.dispose();
      releaseLayout?.();
      insetStyle?.remove();
      overlay?.dispose();
    }
  };
}
