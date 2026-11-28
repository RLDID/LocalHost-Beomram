const sessions = new WeakMap();
let nextCallback = 0;

// NAVER calls its authentication hook even after its async SDK callback has run.
export function acquireNaverMaps(win, appId, onFailure) {
  let session = sessions.get(win);
  if (session && session.appId !== appId) throw new Error('config');
  if (!session) {
    session = createSession(win, appId);
    sessions.set(win, session);
  }
  session.listeners.add(onFailure);
  session.watchAuth();
  if (session.failed) onFailure(session.failed);
  return {
    ready: session.ready,
    release() {
      session.listeners.delete(onFailure);
      if (session.listeners.size) return;
      session.unwatchAuth();
      if (session.failed) sessions.delete(win);
    }
  };
}

function createSession(win, appId) {
  const script = win.document.createElement('script');
  const callback = '__beomramNaverReady' + ++nextCallback;
  const url = new URL('https://oapi.map.naver.com/openapi/v3/maps.js');
  url.searchParams.set('ncpKeyId', appId);
  url.searchParams.set('callback', callback);
  const listeners = new Set();
  let resolve, reject, timer, previousAuth, watching = false;
  let callbackSeen = false;
  const ready = new Promise((ok, fail) => { resolve = ok; reject = fail; });

  function cleanup() {
    win.clearTimeout(timer);
    delete win[callback];
    script.onload = null;
    script.onerror = null;
  }
  function fail(code) {
    if (session.failed) return;
    session.failed = code;
    cleanup();
    script.remove();
    reject(new Error(code));
    for (const notify of listeners) notify(code);
    if (!listeners.size) sessions.delete(win);
  }
  function authFailed(...args) {
    fail('auth');
    if (typeof previousAuth === 'function') previousAuth.apply(win, args);
  }
  const session = {
    appId, ready, listeners, failed: false,
    watchAuth() {
      if (watching) return;
      previousAuth = win.navermap_authFailure;
      win.navermap_authFailure = authFailed;
      watching = true;
    },
    unwatchAuth() {
      if (watching && win.navermap_authFailure === authFailed) {
        if (previousAuth === undefined) delete win.navermap_authFailure;
        else win.navermap_authFailure = previousAuth;
      }
      watching = false;
    }
  };
  session.watchAuth();
  function resolveWhenExported() {
    if (!callbackSeen || session.failed) return;
    const sdk = win.naver?.maps;
    if (typeof sdk?.Map !== 'function' || typeof sdk.OverlayView !== 'function') return;
    cleanup();
    resolve(sdk);
  }
  win[callback] = () => {
    // The live SDK can call back inside its bundle before exporting OverlayView.
    callbackSeen = true;
    win.queueMicrotask(resolveWhenExported);
  };
  script.async = true;
  script.referrerPolicy = 'strict-origin-when-cross-origin';
  script.src = url.href;
  script.onload = resolveWhenExported;
  script.onerror = () => fail('sdk');
  timer = win.setTimeout(() => fail('timeout'), 12000);
  win.document.head.append(script);
  return session;
}
