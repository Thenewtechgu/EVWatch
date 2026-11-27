import { initializeApp } from "firebase/app";
import { GoogleAuthProvider, getAuth } from "firebase/auth";

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || "AIzaSyD-POxKZO27J5yKckHCiamfFA8Hc1F8Q0g",
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || "edustem-eaa63.firebaseapp.com",
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || "edustem-eaa63",
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || "edustem-eaa63.firebasestorage.app",
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || "509074419136",
  appId: import.meta.env.VITE_FIREBASE_APP_ID || "1:509074419136:web:375bd576c50fa2a7e16c25",
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID || "G-NEXG15TRZH",
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

if (import.meta.env.PROD) {
  void import("firebase/analytics").then(async ({ getAnalytics, isSupported }) => {
    if (await isSupported()) getAnalytics(app);
  }).catch(() => {});
}
