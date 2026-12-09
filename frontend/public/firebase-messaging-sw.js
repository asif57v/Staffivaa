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
 * Admin "ring" while Chrome is killed / in the background / the phone is locked.
 * A service worker cannot play audio, so the ring is made by re-alerting the same notification
 * (same tag + renotify: true → sound + vibration again) every ADMIN_RING_INTERVAL_MS until
 * ADMIN_RING_DURATION_MS has passed, or the admin taps / swipes the notification away.
 */
const ADMIN_RING_DURATION_MS = 30000;
const ADMIN_RING_INTERVAL_MS = 4000;
const ADMIN_RING_VIBRATE = [1000, 500, 1000, 500, 1000];
// Results of an admin's own action — show, but don't ring.
const ADMIN_SILENT_TYPES = ['SALARY_RELEASED_SUCCESS', 'PAYROLL_PAYMENT_VERIFIED'];

let adminRingId = 0; // a newer alert takes over; older loops stop repeating
const stoppedAdminRingTags = new Set();

function waitMs(ms) {
  return new Promise(function(resolve) {
    setTimeout(resolve, ms);
  });
}

function hasVisibleAdminTab() {
  return clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(windowClients) {
    return windowClients.some(function(client) {
      try {
        return client.visibilityState === 'visible' && new URL(client.url).pathname.startsWith('/admin');
      } catch (e) {
        return false;
      }
    });
  });
}

function notificationStillShown(tag) {
  return self.registration.getNotifications({ tag: tag }).then(function(list) {
    return list.length > 0;
  });
}

/** Re-alerts the notification `tag` until time is up, it is dismissed, a newer alert arrives, or the admin opens the panel. */
function ringAdminNotification(title, options) {
  const myId = ++adminRingId;
  const tag = options.tag;
  stoppedAdminRingTags.delete(tag);
  const endAt = Date.now() + ADMIN_RING_DURATION_MS;

  function loop() {
    if (Date.now() + ADMIN_RING_INTERVAL_MS > endAt) return Promise.resolve();
    return waitMs(ADMIN_RING_INTERVAL_MS).then(function() {
      if (myId !== adminRingId || stoppedAdminRingTags.has(tag)) return;
      return Promise.all([notificationStillShown(tag), hasVisibleAdminTab()]).then(function(results) {
        const stillShown = results[0];
        const adminLooking = results[1];
        if (!stillShown || adminLooking) return;
        return self.registration.showNotification(title, options).then(loop);
      });
    });
  }

  return self.registration.showNotification(title, options).then(loop).catch(function(err) {
    console.warn('[firebase-messaging-sw.js] admin ring stopped:', err);
  });
}

self.addEventListener('notificationclose', function(event) {
  if (event.notification && event.notification.tag) stoppedAdminRingTags.add(event.notification.tag);
});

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
  // The returned promise keeps the service worker alive while it keeps ringing.
  const show =
    isAdminAlert && ADMIN_SILENT_TYPES.indexOf(notifType) === -1
      ? ringAdminNotification(notificationTitle, options)
      : self.registration.showNotification(notificationTitle, options);
  return Promise.all([show, ringOpenAdminTabs.catch(function() {})]);
});

self.addEventListener('notificationclick', function(event) {
  if (event.notification.tag) stoppedAdminRingTags.add(event.notification.tag);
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
