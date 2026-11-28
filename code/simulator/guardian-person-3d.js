import * as THREE from 'three';
import { createGuardianModel } from './guardian-person-model.js';
import { createAdultMaleModel } from './guardian-person-adult.js';
import { motionCycle } from './guardian-person-motion.js';

export { createGuardianModel };

export function createGuardianPortrait(canvas, lowDetail, onStatus, onMotion) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !lowDetail, alpha: true,
    powerPreference: lowDetail ? 'low-power' : 'default' });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-100, 100, 185, -20, 1, 550);
  camera.position.z = 250;
  scene.add(new THREE.HemisphereLight(0xfff9ed, 0xacb9ca, 1.65));
  const key = new THREE.DirectionalLight(0xfff3dd, 2.1);
  key.position.set(-130, 220, 230);
  scene.add(key);
  let level = 0, target = 0, startLevel = 0, started = 0, raf = 0, timer = 0;
  let moving = false, phase = 0, lastDraw = 0, lastPhase = '', lastReport = 0;
  let lost = false, disposed = false, lastWidth = 0, lastHeight = 0, lastDpr = 0;
  let model = null, currentPerson = null;
  function draw(time = performance.now()) {
    if (lost || disposed || !model || !lastWidth || !lastHeight) return;
    // Integrating time preserves the current gesture through small changes in reported depth.
    const seconds = Math.min(0.15, Math.max(0, time - lastDraw) / 1000);
    phase = moving ? (phase + seconds / (3.68 - 0.24 * level)) % 1 : 0;
    const { shift, glance } = motionCycle(phase);
    const rig = model.pose(level, shift, glance);
    renderer.render(scene, camera);
    lastDraw = time;
    let activity = 'hold';
    if (moving) {
      activity = 'recover';
      if (phase < 0.50 && rig.looking > 0.12) activity = 'look-down';
      else if (phase < 0.66 && rig.support > 0.35) activity = 'support';
      else if (rig.reach > 0.14) activity = 'shift';
    }
    if (!moving || lastPhase !== activity || time - lastReport >= 200) {
      onMotion?.(activity, rig, model.root.scale.y);
      lastPhase = activity;
      lastReport = time;
    }
  }
  const frameInterval = () => lowDetail ? 1000 / 12 : 1000 / (level === target ? 18 : 24);
  function schedule() {
    if (raf || timer || lost || disposed || (level === target && !moving)) return;
    timer = setTimeout(() => {
      timer = 0;
      raf = requestAnimationFrame(tick);
    }, Math.max(0, frameInterval() - (performance.now() - lastDraw)));
  }
  function tick(time) {
    raf = 0;
    const transitioning = level !== target;
    // rAF's supplied timestamp can precede the timer callback on the same refresh.
    if (time - lastDraw < frameInterval()) {
      schedule();
      return;
    }
    if (transitioning) {
      const progress = Math.max(0, Math.min(1, (time - started) / 520));
      level = progress >= 1 ? target : startLevel + (target - startLevel) * progress * progress * (3 - 2 * progress);
    }
    draw(time);
    schedule();
  }
  function cancel() {
    clearTimeout(timer);
    cancelAnimationFrame(raf);
    timer = raf = 0;
  }
  function onLost(event) {
    event.preventDefault();
    lost = true;
    cancel();
    onStatus('fallback');
  }
  function onRestored() {
    lost = false;
    level = target;
    lastPhase = '';
    draw();
    onStatus('webgl');
    schedule();
  }
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  return {
    update(view, next, snap, allowMotion) {
      if (disposed) return;
      const { width, height, bottom, top, person, heightCm } = view;
      const scale = heightCm / 170;
      const changedModel = currentPerson !== person;
      if (changedModel) {
        model?.root.removeFromParent();
        model?.dispose();
        model = person === 'adult-male' ? createAdultMaleModel(lowDetail) : createGuardianModel(lowDetail);
        scene.add(model.root);
        currentPerson = person;
        snap = true;
      }
      const changedScale = model.root.scale.y !== scale;
      model.root.scale.setScalar(scale);
      const dpr = Math.min(window.devicePixelRatio || 1, lowDetail ? 1 : 2);
      const resized = width !== lastWidth || height !== lastHeight || dpr !== lastDpr;
      const animate = allowMotion && next > 0;
      if (!changedModel && !changedScale && !resized && bottom === camera.bottom && top === camera.top && next === target &&
          animate === moving && (!snap || (!moving && level === target))) return;
      if (resized) {
        renderer.setDrawingBufferSize(width, height, dpr);
        lastWidth = width; lastHeight = height; lastDpr = dpr;
      }
      camera.top = top; camera.bottom = bottom;
      const halfWidth = (top - bottom) * width / height / 2;
      // Leave room on the free-arm side, including the widest reach in a narrow portrait.
      const centre = -3 * scale;
      camera.left = centre - halfWidth;
      camera.right = centre + halfWidth;
      camera.updateProjectionMatrix();
      if (!moving || snap) phase = 0;
      moving = animate;
      if (snap || lost) {
        cancel();
        level = target = next;
      } else if (next !== target) {
        startLevel = level; target = next; started = performance.now();
      }
      draw();
      schedule();
    },
    dispose() {
      disposed = true;
      cancel();
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      model?.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    }
  };
}
