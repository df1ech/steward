// Registers the service worker, so that Chrome on Android can install steward as an app.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { /* without the app the site just carries on */ });
