import {
  deletePushSubscriptionCallable,
  savePushSubscriptionCallable,
} from "./firebase";
import type { Language } from "../i18n/translations";

const vapidPublicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined;

export function isWebPushSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}

export function isVapidConfigured(): boolean {
  return Boolean(vapidPublicKey && !vapidPublicKey.includes("your-vapid-public-key"));
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getActivePushSubscription(): Promise<PushSubscription | null> {
  if (!isWebPushSupported()) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

export async function subscribeToEmergencyPush(lang: Language): Promise<PushSubscription> {
  if (!isWebPushSupported()) {
    throw new Error("Web Push is not supported in this browser.");
  }
  if (!isVapidConfigured() || !vapidPublicKey) {
    throw new Error("VAPID public key is not configured.");
  }

  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error("Notification permission was denied.");
  }

  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) as BufferSource,
    });
  }

  const json = sub.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!sub.endpoint || !p256dh || !auth) {
    throw new Error("Browser returned incomplete push subscription keys.");
  }

  await savePushSubscriptionCallable({
    endpoint: sub.endpoint,
    p256dh,
    auth,
    lang,
  });

  return sub;
}

export async function unsubscribeFromEmergencyPush(): Promise<void> {
  const sub = await getActivePushSubscription();
  if (!sub) return;
  await deletePushSubscriptionCallable({ endpoint: sub.endpoint });
  await sub.unsubscribe();
}

export async function syncPushLanguage(lang: Language): Promise<void> {
  try {
    const sub = await getActivePushSubscription();
    if (!sub) return;
    const json = sub.toJSON();
    if (!json.keys?.p256dh || !json.keys?.auth) return;
    await savePushSubscriptionCallable({
      endpoint: sub.endpoint,
      p256dh: json.keys.p256dh,
      auth: json.keys.auth,
      lang,
    });
  } catch {
    // Non-fatal if user is signed out
  }
}
