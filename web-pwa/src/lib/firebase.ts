import { initializeApp } from "firebase/app";
import { GoogleAuthProvider, getAuth } from "firebase/auth";
import { initializeFirestore, memoryLocalCache } from "firebase/firestore";
import { getFunctions, httpsCallable } from "firebase/functions";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET as string | undefined,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

const databaseId =
  (import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined)?.trim() ||
  "(default)";

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.appId &&
    !firebaseConfig.apiKey.includes("your-firebase-api-key") &&
    !firebaseConfig.projectId.includes("your-project-id"),
);

const app = initializeApp(
  isFirebaseConfigured
    ? firebaseConfig
    : {
        apiKey: "placeholder",
        authDomain: "placeholder.firebaseapp.com",
        projectId: "placeholder",
        appId: "1:000000000000:web:placeholder",
      },
);

export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

// Memory-only Firestore cache — all persistent offline caching is managed by our IndexedDB layer.
export const db = initializeFirestore(
  app,
  {
    localCache: memoryLocalCache(),
  },
  databaseId,
);

export const functions = getFunctions(app, "asia-southeast1");

export const claimDeviceCallable = httpsCallable<
  { deviceId: string; name: string },
  { deviceId: string; name: string; deviceKey: string }
>(functions, "claimDevice");

export const removeDeviceCallable = httpsCallable<
  { deviceId: string },
  { ok: boolean; deviceId: string }
>(functions, "removeDevice");

export const savePushSubscriptionCallable = httpsCallable<
  { endpoint: string; p256dh: string; auth: string; lang: "vi" | "en" },
  { ok: boolean }
>(functions, "savePushSubscription");

export const deletePushSubscriptionCallable = httpsCallable<
  { endpoint: string },
  { ok: boolean }
>(functions, "deletePushSubscription");
