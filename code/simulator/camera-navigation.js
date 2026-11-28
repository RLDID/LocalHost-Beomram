import * as THREE from 'three';
import { initialMapZoom } from './map-zoom.js';

export function createCameraNavigation(camera, controls, element, start, target, onChange) {
  const startDistance = start.distanceTo(target);
  let gesture = 'rotate';
  let lastReadout = '';
  const pressed = new Set();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const shift = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  element.tabIndex = 0;
  element.setAttribute('aria-label', '도시 3D 지도. 방향키 또는 WASD로 이동, Q와 E로 고도 조절, 더하기와 빼기로 확대·축소');
  controls.screenSpacePanning = false;
  const focus = () => element.focus({ preventScroll: true });
  const keys = new Set(['KeyW','KeyA','KeyS','KeyD','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','KeyQ','KeyE']);
  function key(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === '+' || event.key === '-' || event.key === '=') {
      if (event.type === 'keydown') setZoom(read().zoom * (event.key === '-' ? 1 / 1.25 : 1.25));
      event.preventDefault();
      return;
    }
    if (!keys.has(event.code)) return;
    event.preventDefault();
    if (event.type === 'keydown') pressed.add(event.code);
    else pressed.delete(event.code);
  }
  const clearKeys = () => pressed.clear();
  function read() {
    const zoom = startDistance / controls.getDistance();
    return { gesture, zoom, zoomMode: zoom < .80 ? 'region' : zoom >= 2.15 ? 'close' : 'block' };
  }
  function notify() {
    const state = read(), display = state.gesture + ':' + state.zoom.toFixed(2) + ':' + state.zoomMode;
    if (display !== lastReadout) { lastReadout = display; onChange?.(state); }
  }
  function setGesture(mode) {
    if (mode !== 'pan' && mode !== 'rotate') throw new RangeError('Unknown camera gesture.');
    gesture = mode;
    controls.mouseButtons.LEFT = mode === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    controls.mouseButtons.RIGHT = mode === 'pan' ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
    controls.touches.ONE = mode === 'pan' ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    controls.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    notify();
  }
  function distanceAtZoom(zoom) {
    if (!Number.isFinite(zoom) || zoom <= 0) throw new RangeError('Zoom must be positive.');
    return THREE.MathUtils.clamp(startDistance / zoom, controls.minDistance, controls.maxDistance);
  }
  function setZoom(zoom) {
    const distance = distanceAtZoom(zoom);
    camera.position.sub(controls.target).setLength(distance).add(controls.target);
    controls.update();
    notify();
  }
  function advance(seconds) {
    if (!pressed.size) return;
    camera.getWorldDirection(forward);
    forward.y = 0; forward.normalize();
    right.crossVectors(forward, up).normalize();
    shift.set(0,0,0);
    if (pressed.has('KeyW') || pressed.has('ArrowUp')) shift.add(forward);
    if (pressed.has('KeyS') || pressed.has('ArrowDown')) shift.sub(forward);
    if (pressed.has('KeyD') || pressed.has('ArrowRight')) shift.add(right);
    if (pressed.has('KeyA') || pressed.has('ArrowLeft')) shift.sub(right);
    if (pressed.has('KeyE')) shift.add(up);
    if (pressed.has('KeyQ')) shift.sub(up);
    shift.normalize().multiplyScalar(Math.min(.07, seconds) * Math.max(10, controls.getDistance() * .55));
    camera.position.add(shift); controls.target.add(shift);
  }
  function lookFrom(eye, aim) {
    clearKeys();
    const damping = controls.enableDamping;
    controls.enableDamping = false; controls.update();
    camera.position.copy(eye); controls.target.copy(aim);
    controls.update(); controls.enableDamping = damping;
    setGesture('rotate');
  }
  function reset(zoom = initialMapZoom, offset) {
    const aim = target.clone();
    if (offset) aim.add(offset);
    const eye = start.clone().sub(target).setLength(distanceAtZoom(zoom)).add(aim);
    lookFrom(eye, aim);
  }
  element.addEventListener('pointerdown', focus);
  element.addEventListener('keydown', key); element.addEventListener('keyup', key);
  element.addEventListener('blur', clearKeys); window.addEventListener('blur', clearKeys);
  reset();
  controls.addEventListener('change', notify);
  return { read, setGesture, setZoom, advance, reset, lookFrom, dispose() {
    element.removeEventListener('pointerdown', focus);
    element.removeEventListener('keydown', key); element.removeEventListener('keyup', key);
    element.removeEventListener('blur', clearKeys); window.removeEventListener('blur', clearKeys);
    controls.removeEventListener('change', notify);
  }};
}
