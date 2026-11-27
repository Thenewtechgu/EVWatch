# BatterySafe Android Firebase Setup & Deployment Guide

> **Billing Note (Blaze Plan & Budget Alert):**  
> Cloud Functions (2nd gen) and Firestore TTL policies require the **Firebase Blaze (pay-as-you-go)** plan. Set a monthly billing budget alert in **Google Cloud Console -> Billing -> Budgets & alerts** (e.g., $1–$5/month) before deploying. The hourly-bucket data model is designed to stay inside the free tier (`20,000 writes/day`, `50,000 reads/day`, `1 GiB` storage).

---

## 1. Android Firebase Configuration (`app/google-services.json`)
Your Android app (`com.Firenex.evwatch`) already reads its API key, Project ID (`edustem-eaa63`), Storage Bucket, and Android App ID directly from `app/google-services.json` — **no manual `.env` API keys are required for Android**.

To enable **Google Sign-In** on Android (`oauth_client` is currently `[]` in `app/google-services.json`):
1. Open **Firebase Console (`edustem-eaa63`) -> Project Settings -> Your apps -> Android (`com.Firenex.evwatch`)**.
2. Click **Add fingerprint** and paste your debug SHA-1:
   `19:DA:B0:3A:69:F5:B7:F1:1A:31:8A:46:0E:21:0F:15:55:F5:10:35`
3. Under **Authentication -> Sign-in method**, enable **Google** (and optionally **Email/Password** for password reset emails).
4. Re-download `google-services.json` and replace `app/google-services.json`.

---

## 2. Deploy Firestore Rules, Indexes, and Cloud Functions (`asia-southeast1`)
1. Install Firebase CLI and log in:
   ```bash
   npm install -g firebase-tools
   firebase login
   firebase use edustem-eaa63
   ```
2. Build and deploy Firestore rules, field-exemption indexes (`readings` unindexed), and Cloud Functions (`ingest`, `claimDevice`, `removeDevice`):
   ```bash
   cd functions
   npm install
   npm run build
   cd ..
   firebase deploy --only firestore:rules,firestore:indexes,functions
   ```

---

## 3. Enable 14-Day Firestore TTL Policy on `expireAt` (`hours` Collection Group)
### Option A: `gcloud` CLI
```bash
gcloud firestore fields ttls update expireAt \
  --collection-group=hours \
  --enable-ttl \
  --project=edustem-eaa63
```
### Option B: Firebase / Google Cloud Console
1. Open **Firebase Console (`edustem-eaa63`) -> Firestore Database -> Time-to-live (TTL)**.
2. Click **Create policy**, set **Collection group** to `hours`, **Timestamp field** to `expireAt`, and click **Create**.

---

## 4. ESP32 HTTP Request Specification (`ingest`)
- **URL:** `https://asia-southeast1-edustem-eaa63.cloudfunctions.net/ingest`
- **Method:** `POST`
- **Headers:**
  - `Content-Type: application/json`
  - `X-Device-Id: <YOUR_DEVICE_ID>`
  - `X-API-Key: <RAW_DEVICE_KEY_FROM_BLE_PAIRING>`
- **Body (1 to 30 readings):**
  ```json
  {
    "readings": [
      {
        "t": 1764140400,
        "r_temp": 29.4,
        "temp": 34.8,
        "mq135": 210,
        "tvocs": 320,
        "status": 1
      }
    ]
  }
  ```
  - `t` is optional (Unix epoch seconds). If omitted, the server assigns server time and offsets earlier items in the batch by 10 seconds each.
  - Send **1 reading every 10 seconds**, or **batch 3 to 6 readings every 30–60 seconds** to cut Firestore writes by 3x–6x.
