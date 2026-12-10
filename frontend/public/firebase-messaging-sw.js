importScripts('https://www.gstatic.com/firebasejs/10.8.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.8.1/firebase-messaging-compat.js');

const firebaseConfig = {
  apiKey: "AIzaSyBIc8dsHcFe8PlzE3N8fC9bUlao4_Q_4Jo",
  authDomain: "staffivaa-e85a7.firebaseapp.com",
  projectId: "staffivaa-e85a7",
  storageBucket: "staffivaa-e85a7.firebasestorage.app",
  messagingSenderId: "344482651701",
  appId: "1:344482651701:web:7008da6739d48e0a931b7c",
  measurementId: "G-7EVWEG0LZ3"
};

firebase.initializeApp(firebaseConfig);

const messaging = firebase.messaging();

/*
 * Admin alert while Chrome is killed / in the background / the phone is locked: shown once.
 * A service worker cannot play audio, so how long it rings is the length of the sound chosen for
 * this site's notification channel in Android settings (pick a long ringtone there).
 */
const ADMIN_RING_VIBRATE = [1000, 500, 1000, 500, 1000, 500, 1000, 500, 1000];

messaging.onBackgroundMessage(function(payload) {
  console.log('[firebase-messaging-sw.js] Received background message ', payload);
  const data = payload.data || {};
  const notificationTitle = data.title || payload.notification?.title || 'Staffivaa';
  const notificationBody = data.body || data.message || payload.notification?.body || '';
  const notifType = String(data.type || '').toUpperCase();
  const isJobAlert = notifType === 'NEW_ORDER' || notifType === 'BOOKING_CREATED';
  // Admin alerts behave like a ring while the phone is locked / the browser is in the background:
  // long vibration, system notification sound (silent: false), and they stay until dismissed.
  const isAdminAlert = String(data.recipientRole || data.role || '').toLowerCase() === 'admin';

  // A service worker cannot play audio. If an admin tab is open (but hidden / in the background, which is
  // why FCM came here instead of the page), ask it to play the ring. Covers the case where that tab's
  // socket dropped (e.g. after the laptop slept) and so never got the live event.
  const ringOpenAdminTabs = isAdminAlert
    ? clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
        windowClients.forEach((client) => {
          try {
            if (new URL(client.url).pathname.startsWith('/admin')) {
              client.postMessage({ type: 'ADMIN_RING', data: data });
            }
          } catch (e) {
            /* ignore */
          }
        });
      })
    : Promise.resolve();

  const options = {
    body: notificationBody,
    icon: '/logo.png',
    badge: '/favicon.svg',
    tag: 'staffivaa-notif-' + String(data.relatedId || data.assignmentId || data.type || notificationTitle),
    renotify: true,
    requireInteraction: isJobAlert || isAdminAlert,
    silent: false,
    vibrate: isAdminAlert ? ADMIN_RING_VIBRATE : [300, 150, 300],
    data: {
      ...data,
      title: notificationTitle,
      body: notificationBody,
    },
  };

  // Admin pushes are data-only (see backend notificationService), so this is the only notification shown.
  const show = self.registration.showNotification(notificationTitle, options);
  return Promise.all([show, ringOpenAdminTabs.catch(function() {})]);
});

self.addEventListener('notificationclick', function(event) {
  event.notification.close();
  const notifData = (event.notification && event.notification.data) || {};
  let targetUrl = notifData.url || '/app/jobs';
  const aid = notifData.assignmentId || notifData.relatedId;
  if (aid && !targetUrl.includes('assignmentId=')) {
    targetUrl += (targetUrl.includes('?') ? '&' : '?') + `assignmentId=${aid}`;
  }
  
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (let i = 0; i < windowClients.length; i++) {
        const client = windowClients[i];
        if (client.url.includes(self.registration.scope) && 'focus' in client) {
          client.focus();
          client.postMessage({
            type: 'NAVIGATE_TO_URL',
            url: targetUrl,
            data: notifData,
          });
          return;
        }
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
