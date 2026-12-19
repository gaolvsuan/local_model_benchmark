'use strict';
const session = document.querySelector('meta[name="session"]').content;
async function api(url, body) {
  const res = await fetch(url, {
    headers: { 'X-Luma-Session': session, 'Content-Type': 'application/json' },
    method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error?.message || '请刷新页面重试');
  return value;
}
let timer;
function toast(message) {
  const notice = document.querySelector('#notice');
  clearTimeout(timer);
  notice.hidden = false;
  notice.textContent = message;
  timer = setTimeout(() => { notice.hidden = true; }, 4000);
}
const url = new URL(location.href);
window.LumaBench.mount(document.querySelector('#root'), api, toast,
  url.searchParams.get('demo') === '1', preview => {
    if (preview) url.searchParams.set('demo','1');
    else url.searchParams.delete('demo');
    history.replaceState(null,'',url);
  });
