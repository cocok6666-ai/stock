/* 앱을 껐다 켜도 항상 최신 화면을 받도록: 화면(HTML)·스크립트는 네트워크 우선(캐시 무시), 오프라인일 때만 마지막 사본 사용 */
var SHELL='shell-v1';
self.addEventListener('install',function(e){self.skipWaiting()});
self.addEventListener('activate',function(e){e.waitUntil(self.clients.claim())});
self.addEventListener('fetch',function(e){
  var r=e.request;
  if(r.method!=='GET')return;
  var u=new URL(r.url);
  if(u.origin!==location.origin)return;
  var isPage=r.mode==='navigate'||/\.(html|js)$/.test(u.pathname)||u.pathname.slice(-1)==='/';
  if(!isPage)return;
  var key=r.mode==='navigate'?u.origin+u.pathname:r.url.split('?')[0];
  e.respondWith(
    fetch(r,{cache:'no-store'}).then(function(res){
      if(res&&res.ok){var c=res.clone();caches.open(SHELL).then(function(h){h.put(key,c)}).catch(function(){})}
      return res;
    }).catch(function(){return caches.open(SHELL).then(function(h){return h.match(key)}).then(function(m){return m||Response.error()})})
  );
});

/* CHASER 포착 알림을 누르면 앱 화면으로 */
self.addEventListener('notificationclick',function(e){e.notification.close();e.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(function(L){for(var i=0;i<L.length;i++){if('focus' in L[i])return L[i].focus()}return self.clients.openWindow((e.notification.data&&e.notification.data.u)||'./')}))});
