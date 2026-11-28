const depth = document.getElementById('depth'), notice = document.getElementById('notice');
let timer, request;
async function refresh() {
  const controller = request = new AbortController();
  try {
    const response = await fetch('/example-api/ward-depth', { cache:'no-store', signal:controller.signal });
    if (!response.ok) throw new Error();
    const { depth_cm } = await response.json();
    if (depth_cm !== null && !(Number.isFinite(depth_cm) && depth_cm >= 0)) throw new Error();
    if (request !== controller) return;
    depth.textContent = depth_cm === null ? '수심 미산출' : depth_cm + ' cm';
    notice.textContent = '';
  } catch {
    if (controller.signal.aborted) return;
    depth.textContent = '조회 불가';
    notice.textContent = '중계 연결을 다시 확인하고 있습니다.';
  } finally {
    if (request === controller) timer = setTimeout(refresh, 600);
  }
}
window.addEventListener('pageshow', refresh);
window.addEventListener('pagehide', () => { clearTimeout(timer); request?.abort(); request = null; });
