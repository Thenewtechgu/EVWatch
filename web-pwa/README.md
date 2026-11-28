# EVWatch web

The Vietnamese and English homepage explains EVWatch battery monitoring and shows an explicitly labeled sample. The signed-in dashboard uses the same Firebase account and Supabase Edge Function as Android. Pairing, Wi-Fi provisioning and device management take place in the Android app.

## Run locally

Copy `.env.example` to `.env.local` and set the Supabase project URL and its public publishable key or legacy anon key. The EVWatch Firebase Web config is already in the client. Optional Firebase environment variables override the project settings. Never put a Supabase service-role or secret key in a `VITE_*` variable.

Run `npm ci` and then `npm run dev`. Use `npm run build` to type-check and generate `dist/`.

## Vercel

Import the repository in Vercel and select `web-pwa` as the root directory. The checked-in Vercel config selects Vite and the `dist` output. Choose `web-app` as the production branch if this site should deploy from that branch. Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLIC_KEY` on the applicable environments before deploying.

Add the Vercel hostname to Firebase Authentication → Settings → Authorized domains. Enable Google and Email/Password in Firebase if applicable to your account. To test sign-in locally, authorize `localhost` as well. Keep the Supabase `app-api` function configured for the same Firebase project.

After deploying, sign in with an account that has a paired device, select the device and check its latest reading and history. With no paired device, the dashboard shows how to pair one on Android. The web app uses the `devices` and `chart` GET actions and reads the latest ESP32 sensor snapshot through the `charging` GET action. The existing Edge Function verifies the Firebase token and checks device ownership.
