// The chat is online-only. Never store accounts, messages or files on this device.
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || new URL(request.url).pathname !== '/') return;
  event.respondWith(fetch(request).catch(() => new Response(
    '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Unicorn Chat</title><h1>🦄 Unicorn Chat</h1><p>Нет связи с сервером. Проверьте интернет и обновите страницу.</p><a href="/">Повторить</a></html>',
    {headers:{'Content-Type':'text/html; charset=utf-8'}}
  )));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:'window'}).then(windows=>{
  const chat=windows.find(window=>new URL(window.url).pathname==='/');
  return chat?chat.focus():self.clients.openWindow('/');
 }));
});
