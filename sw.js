// The chat is online-only. Never store accounts, messages or files on this device.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || new URL(request.url).pathname !== '/') return;
  const unavailable=()=>new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Unicorn Chat</title><h1>🦄 Unicorn Chat</h1><p>Нет связи с сервером.</p><form><button>Перезагрузить приложение</button></form></html>',
    {headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'}}
  );
  event.respondWith(fetch(request).then(response=>response.status>=500?unavailable():response).catch(unavailable));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:'window'}).then(windows=>{
  const chat=windows.find(window=>new URL(window.url).pathname==='/');
  return chat?chat.focus():self.clients.openWindow('/');
 }));
});
