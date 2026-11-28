import { createGuardianFrames, sameKey } from './guardian-state.js';

/** One server-owned source per family/demo. Readers on any device share its scalar. */
export function createWardDepthSource() {
  const frames = createGuardianFrames();
  let registration = null, expected = null, closed = false;

  return {
    selectLocation(siteId) {
      if (closed || siteId === registration) return;
      frames.selectLocation(siteId);
      registration = siteId;
      expected = null;
    },
    beginUpdate(key) {
      if (closed) return null;
      if (key !== undefined) {
        if (!frames.acceptsKey(key) || registration !== null && key.site_id !== registration) return null;
        if (expected && (key.demo_id !== expected.demo_id || expected.site_id === key.site_id &&
            (key.frame_revision < expected.frame_revision ||
             key.frame_revision === expected.frame_revision && !sameKey(key, expected)))) return null;
        expected = { ...key };
      }
      return frames.beginUpdate();
    },
    setFrame(snapshot, ticket) {
      if (closed || registration !== null && snapshot?.ward_location?.site_id !== registration) return false;
      if (expected) {
        if (snapshot?.demo_id !== expected.demo_id || snapshot?.ward_location?.site_id !== expected.site_id) return false;
        if (snapshot.environment_mode === 'scenario' && !sameKey(expected, snapshot.risk?.frame_key)) return false;
      }
      if (!frames.setState(snapshot, ticket)) return false;
      expected = null;
      return true;
    },
    read() {
      const pending = expected && !sameKey(expected, frames.key);
      return { depth_cm: pending ? null : frames.depthCm };
    },
    dispose() { closed = true; expected = null; frames.dispose(); }
  };
}
