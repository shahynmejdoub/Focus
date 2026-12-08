/* Service worker de Focus : garde l'appli utilisable hors ligne et alimente le widget Windows « To-do du jour ».
   L'appli envoie la liste du jour à chaque changement ; elle est rangée ici car un service worker
   ne peut pas lire le stockage de la page. */
const SHELL = 'focus-shell-v3';
const STORE = 'focus-widget';
const STATE_URL = './__widget-state';
const TAG = 'focus-todo';
const FILES = ['./', './index.html', './manifest.webmanifest', './widgets/todo-template.json', './widgets/todo-data.json', './icons/icon-192.png', './icons/icon-512.png'];
const MAX_ROWS = 8;

self.addEventListener('install', e => {
    e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
    e.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(k => k !== SHELL && k !== STORE).map(k => caches.delete(k)));
        await self.clients.claim();
        await updateWidget();
    })());
});

/* Réseau d'abord (pour recevoir les mises à jour), cache en secours hors ligne.
   Les modules Firebase et la police sont aussi gardés, pour que Focus s'ouvre sans connexion. */
const CDN = ['www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
self.addEventListener('fetch', e => {
    const url = new URL(e.request.url);
    const same = url.origin === location.origin, cdn = CDN.includes(url.hostname);
    if (e.request.method !== 'GET' || (!same && !cdn)) return;
    e.respondWith((async () => {
        const cache = await caches.open(SHELL);
        try {
            const res = await fetch(e.request);
            if (res.ok || res.type === 'opaque') cache.put(e.request, res.clone());
            return res;
        } catch {
            return (await cache.match(e.request, { ignoreSearch: same })) || (same ? await cache.match('./index.html') : null) || Response.error();
        }
    })());
});

/* ---------- État du widget ---------- */
const dayKey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

async function readState() {
    try {
        const res = await (await caches.open(STORE)).match(STATE_URL);
        return res ? await res.json() : null;
    } catch { return null; }
}
async function writeState(state) {
    const cache = await caches.open(STORE);
    await cache.put(STATE_URL, new Response(JSON.stringify(state), { headers: { 'Content-Type': 'application/json' } }));
}

/* Après minuit, sans que l'appli ait été rouverte, on bascule sur la liste prévue pour le lendemain. */
function cardData(state) {
    const t = dayKey(new Date());
    let items = [], stale = false;
    if (state && state.day === t) items = state.items || [];
    else if (state && state.next && state.next.day === t) items = state.next.items || [];
    else stale = true;
    const done = items.filter(i => i.done).length;
    return {
        title: "Aujourd'hui",
        count: items.length ? done + '/' + items.length : '',
        empty: stale ? 'Ouvre Focus pour charger la liste du jour.' : (items.length ? '' : 'Rien de prévu.'),
        items: items.slice(0, MAX_ROWS).map(i => ({ mark: i.done ? '✓' : i.star ? '★' : '○', text: i.text, done: !!i.done })),
        more: items.length > MAX_ROWS ? '+ ' + (items.length - MAX_ROWS) + ' de plus dans Focus' : ''
    };
}

async function updateWidget() {
    if (!self.widgets) return;                                  // navigateur sans widgets : rien à faire
    try {
        const widget = await self.widgets.getByTag(TAG);
        if (!widget) return;
        const cache = await caches.open(SHELL);
        const url = widget.definition.msAcTemplate;
        let res = await cache.match(url);
        if (!res) res = await fetch(url);
        const template = await res.text();
        const data = JSON.stringify(cardData(await readState()));
        await self.widgets.updateByTag(TAG, { template, data });
    } catch (err) { console.warn('[Focus] widget non mis à jour :', err); }
}

self.addEventListener('message', e => {
    if (!e.data || e.data.type !== 'widget-state') return;
    e.waitUntil(writeState(e.data.state).then(updateWidget));
});

self.addEventListener('widgetinstall', e => {
    e.waitUntil((async () => {
        try {                                                   // rafraîchissement régulier, pour le passage de minuit
            const tags = await self.registration.periodicSync.getTags();
            if (!tags.includes(TAG)) await self.registration.periodicSync.register(TAG, { minInterval: 60 * 60 * 1000 });
        } catch {}
        await updateWidget();
    })());
});
self.addEventListener('widgetuninstall', e => {
    e.waitUntil((async () => {
        try { if (e.widget.instances.length === 1) await self.registration.periodicSync.unregister(TAG); } catch {}
    })());
});
self.addEventListener('widgetresume', e => e.waitUntil(updateWidget()));
self.addEventListener('periodicsync', e => { if (e.tag === TAG) e.waitUntil(updateWidget()); });

/* Boutons des notifications (Pause, Reprendre, Fait) : transmis à Focus s'il est ouvert,
   sinon Focus s'ouvre avec l'action dans l'adresse. */
self.addEventListener('notificationclick', e => {
    const action = e.action, data = e.notification.data || {};
    if (data.kind !== 'pomo') e.notification.close();
    e.waitUntil((async () => {
        const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (action && all.length) { all.forEach(c => c.postMessage({ type: 'notif-action', action, data })); return; }
        if (all.length && all[0].focus) return all[0].focus();
        return self.clients.openWindow('./' + (action ? '#act-' + action + (data.habitId ? '-' + data.habitId : '') : ''));
    })());
});

self.addEventListener('widgetclick', e => {
    if (e.action !== 'open') return;
    e.waitUntil((async () => {
        const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        if (all.length && all[0].focus) return all[0].focus();
        return self.clients.openWindow('./');
    })());
});
