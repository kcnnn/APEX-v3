const cacheName = 'apex-inspection-shell-80';
const shell = [
    'index.html', 'home.css', 'home.js', 'apex-ui.css', 'inspection-house.webp',
    'inspection-capture.html', 'inspection-capture.css', 'inspection-capture.js', 'inspection-roof-form.js', 'inspection-risk-photo.js', 'inspection-damage-notes.js', 'inspection-downspout-evidence.js', 'inspection-water-evidence.js',
    'inspection-workspace.html', 'inspection-guided.js', 'inspection-guided.css', 'inspection-field.css', 'inspection-field.js',
    'inspection-review.html', 'inspection-review.css', 'inspection-review.js', 'inspection-report-summary.js', 'inspection-summary-evidence.js',
    'inspection-estimate.js', 'inspection-scope.js', 'inspection-backup.js', 'inspection-downloads.js', 'claim-notes.js', 'inspection-store.js',
    'observation-extraction.js', 'api-config.js', 'api-setup.html', 'styles.css', 'elevation-styles.css', 'refined-theme.css',
    'photo-import.js', 'inspection-photo-quality.js', 'vendor/heic-to-1.5.2/dist/csp/heic-to.js',
    'apex-offline-register.js', 'inspection-voice-preview.js', 'inspection-narration.js', 'inspection-voice-processor.js',
    'inspection-review-swipe.js', 'inspection-section-labels.js'
];
const scope = new URL(self.registration.scope);
const assets = new Set(shell.map(asset => new URL(asset, scope).href));

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(cacheName);
        await cache.addAll([...assets].map(url => new Request(url, { cache: 'reload' })));
        await self.skipWaiting();
    })());
});
self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const names = await caches.keys();
        await Promise.all(names.filter(name => name.startsWith('apex-inspection-shell-') && name !== cacheName)
            .map(name => caches.delete(name)));
        await self.clients.claim();
    })());
});
self.addEventListener('fetch', event => {
    if (event.request.method !== 'GET') return;
    const url = new URL(event.request.url);
    url.search = '';
    const key = url.href === scope.href ? new URL('index.html', scope).href : url.href;
    if (!assets.has(key)) return;
    event.respondWith((async () => {
        const cache = await caches.open(cacheName);
        try {
            // The shell can update even while the browser still has an older HTTP cache entry.
            const response = await fetch(event.request, { cache: 'no-cache' });
            if (!response.ok) return (await cache.match(key)) || response;
            try { await cache.put(key, response.clone()); }
            catch { /* Cached quota does not prevent online capture. */ }
            return response;
        } catch {
            return (await cache.match(key)) || Response.error();
        }
    })());
});
