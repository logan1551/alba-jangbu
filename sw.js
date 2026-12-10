// 이 파일이 하는 일: 알바 장부를 인터넷 없이도 열리게 앱 파일을 폰에 저장해 둔다 (서비스 워커).
// 앱 파일(화면·글꼴·아이콘)만 저장한다. 사용자의 근무 기록은 여기 없다 (localStorage에만 있음). 외부로 아무것도 보내지 않는다.
// 앱 파일을 고치면 VERSION을 올려야 새 파일이 들어간다.
const VERSION = 'alba-v3';
const FILES = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 같은 주소의 파일만: 인터넷이 되면 새 파일을 받아 저장하고, 안 되면 저장해 둔 걸 쓴다 (네트워크 먼저).
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
