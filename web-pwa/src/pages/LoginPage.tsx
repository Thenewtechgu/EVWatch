import { useState, FormEvent } from "react";
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
} from "firebase/auth";
import { ArrowLeft, CheckCircle2, KeyRound, Loader2 } from "lucide-react";
import { useI18n } from "../i18n/I18nContext";
import { auth, googleProvider } from "../lib/firebase";

interface LoginPageProps {
  initialSignUp?: boolean;
  onBackToHome: () => void;
}

export function LoginPage({ initialSignUp = false, onBackToHome }: LoginPageProps) {
  const { lang, setLang, t } = useI18n();
  const [isSignUp, setIsSignUp] = useState(initialSignUp);
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [useEmailMode, setUseEmailMode] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [resetEmail, setResetEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetSuccess, setResetSuccess] = useState(false);

  async function handleGoogleLogin() {
    setError(null);
    setGoogleLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (
        code === "auth/popup-blocked" ||
        code === "auth/operation-not-supported-in-this-environment"
      ) {
        try {
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch {
          // Show the same localized error if the redirect also fails.
        }
      }
      setError(lang === "vi" ? "Không thể đăng nhập bằng Google." : "Google sign-in failed.");
      setGoogleLoading(false);
    }
  }

  function resolveAuthEmail(raw: string): string {
    const cleaned = raw.trim().toLowerCase();
    if (useEmailMode || cleaned.includes("@")) {
      return cleaned;
    }
    const safeUser = cleaned.replace(/[^a-z0-9._-]/g, "");
    return `${safeUser}@users.batterysafe.app`;
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const authEmail = resolveAuthEmail(identifier);
      if (isSignUp) {
        const created = await createUserWithEmailAndPassword(auth, authEmail, password);
        // A verified email lets other owners find this account when sharing a device.
        if (!authEmail.endsWith("@users.batterysafe.app")) {
          await sendEmailVerification(created.user).catch(() => undefined);
        }
      } else {
        await signInWithEmailAndPassword(auth, authEmail, password);
      }
    } catch (err) {
      setError(lang === "vi" ? "Không thể xác thực. Vui lòng kiểm tra thông tin đăng nhập." : "Authentication failed. Check your sign-in details.");
    } finally {
      setLoading(false);
    }
  }

  async function handleResetSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setResetSuccess(false);
    const cleaned = resetEmail.trim();
    // Username-only accounts use a placeholder address that can't receive mail.
    if (!cleaned.includes("@") || cleaned.toLowerCase().endsWith("@users.batterysafe.app")) {
      setError(t.resetUsernameNote);
      return;
    }
    setLoading(true);
    try {
      // Firebase guide: send the reset email in the user's language and link back to sign-in.
      auth.languageCode = lang;
      await sendPasswordResetEmail(auth, cleaned, { url: `${location.origin}/#login`, handleCodeInApp: false });
      setResetSuccess(true);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "auth/user-not-found") {
        // Same answer as success, so the form can't reveal which emails have accounts.
        setResetSuccess(true);
      } else if (code === "auth/invalid-email" || code === "auth/missing-email") {
        setError(lang === "vi" ? "Nhập địa chỉ email hợp lệ." : "Enter a valid email address.");
      } else if (code === "auth/too-many-requests") {
        setError(lang === "vi" ? "Đã gửi quá nhiều yêu cầu. Hãy thử lại sau." : "Too many requests. Try again later.");
      } else {
        setError(lang === "vi" ? "Không thể gửi email đặt lại mật khẩu. Kiểm tra kết nối và thử lại." : "Couldn’t send the reset email. Check your connection and try again.");
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex flex-col justify-center items-center px-4 py-6">
      <div className="w-full max-w-md space-y-4">
        {/* Top bar with Back to Home + Brand + VI/EN Switcher */}
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onBackToHome}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border border-[var(--line)] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            {t.homeBackBtn}
          </button>

          <div className="flex items-center gap-2">
            <img src="/icon.svg" alt="EVWatch" className="w-7 h-7 rounded-lg shadow-sm" />
            <span className="text-sm font-bold">{t.appName}</span>
          </div>

          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setLang("vi")}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                lang === "vi"
                  ? "bg-[var(--blue)] text-[var(--on-blue)] border-transparent"
                  : "border-[var(--line)] text-slate-600 dark:text-slate-300"
              }`}
            >
              VI
            </button>
            <button
              type="button"
              onClick={() => setLang("en")}
              className={`px-3 py-1.5 rounded-full text-xs font-semibold border ${
                lang === "en"
                  ? "bg-[var(--blue)] text-[var(--on-blue)] border-transparent"
                  : "border-[var(--line)] text-slate-600 dark:text-slate-300"
              }`}
            >
              EN
            </button>
          </div>
        </div>

        {isForgotPassword ? (
          <form
            onSubmit={handleResetSubmit}
            className="rounded-2xl bg-[var(--surface)] border border-[var(--line)] p-6 space-y-4 shadow-sm"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[var(--bg)] flex items-center justify-center">
                <KeyRound className="w-4 h-4 text-slate-700 dark:text-slate-200" />
              </div>
              <div>
                <h1 className="text-lg font-bold leading-tight">{t.forgotPasswordTitle}</h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {t.forgotPasswordDesc}
                </p>
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {t.email}
              </label>
              <input
                type="email"
                required
                value={resetEmail}
                onChange={(e) => setResetEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-xl border border-[var(--line)] bg-transparent px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--cyan)]"
              />
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {t.resetUsernameNote}
              </p>
            </div>

            {resetSuccess && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-start gap-2 text-xs text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{t.resetEmailSent}</span>
              </div>
            )}

            {error && <p className="text-xs text-[var(--danger-text)] font-medium">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-[var(--blue)] text-[var(--on-blue)] font-semibold py-3 text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              {t.sendResetEmailBtn}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsForgotPassword(false);
                setError(null);
                setResetSuccess(false);
              }}
              className="w-full text-center text-xs text-slate-500 dark:text-slate-400 hover:underline pt-0.5"
            >
              {t.backToLogin}
            </button>
          </form>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="rounded-2xl bg-[var(--surface)] border border-[var(--line)] p-6 space-y-3.5 shadow-sm"
          >
            <h1 className="text-lg font-bold">
              {isSignUp ? t.signUpTitle : t.loginTitle}
            </h1>

            <button
              type="button"
              disabled={googleLoading}
              onClick={handleGoogleLogin}
              className="w-full rounded-xl border border-[var(--line)] bg-[var(--bg)] hover:bg-slate-50 dark:hover:bg-slate-800/80 py-2.5 px-4 text-sm font-semibold flex items-center justify-center gap-2.5 disabled:opacity-50 transition-colors"
            >
              {googleLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <GoogleIcon />
              )}
              {t.continueWithGoogle}
            </button>

            <div className="relative flex items-center py-0.5">
              <div className="flex-grow border-t border-[var(--line)]" />
              <span className="shrink mx-3 text-[11px] uppercase tracking-wider text-slate-400">
                {t.orDivider}
              </span>
              <div className="flex-grow border-t border-[var(--line)]" />
            </div>

            {/* Toggle between No-Email Username and Email */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-[var(--bg)] p-1">
              <button
                type="button"
                onClick={() => {
                  setUseEmailMode(false);
                  setIdentifier("");
                  setError(null);
                }}
                className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-colors ${
                  !useEmailMode
                    ? "bg-[var(--surface)] text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                {t.authModeUsername}
              </button>
              <button
                type="button"
                onClick={() => {
                  setUseEmailMode(true);
                  setIdentifier("");
                  setError(null);
                }}
                className={`py-1.5 px-2 rounded-lg text-[11px] font-semibold transition-colors ${
                  useEmailMode
                    ? "bg-[var(--surface)] text-slate-900 dark:text-white shadow-sm"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                {t.authModeEmail}
              </button>
            </div>

            <div className="space-y-1">
              <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                {useEmailMode ? t.email : t.username}
              </label>
              <input
                type={useEmailMode ? "email" : "text"}
                required
                minLength={3}
                pattern={useEmailMode ? undefined : "[A-Za-z0-9._-]{3,32}"}
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={useEmailMode ? "name@example.com" : "minh_ebike"}
                className="w-full rounded-xl border border-[var(--line)] bg-transparent px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--cyan)]"
              />
              {!useEmailMode && isSignUp && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400">
                  {t.usernameHint}
                </p>
              )}
            </div>

            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-300">
                  {t.password}
                </label>
                {!isSignUp && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsForgotPassword(true);
                      setError(null);
                      setResetSuccess(false);
                      if (identifier.includes("@")) {
                        setResetEmail(identifier.trim());
                      }
                    }}
                    className="text-xs font-medium text-sky-600 dark:text-sky-400 hover:underline"
                  >
                    {t.forgotPasswordLink}
                  </button>
                )}
              </div>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl border border-[var(--line)] bg-transparent px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[var(--cyan)]"
              />
            </div>

            {error && <p className="text-xs text-[var(--danger-text)] font-medium">{error}</p>}

            <button
              type="submit"
              disabled={loading}
              className="w-full rounded-xl bg-[var(--blue)] text-[var(--on-blue)] font-semibold py-3 text-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {loading && <Loader2 className="w-4 h-4 animate-spin" />}
              {isSignUp ? t.signUp : t.signIn}
            </button>

            <button
              type="button"
              onClick={() => {
                setIsSignUp((v) => !v);
                setError(null);
              }}
              className="w-full text-center text-xs text-slate-500 dark:text-slate-400 hover:underline pt-0.5"
            >
              {isSignUp ? t.switchToSignIn : t.switchToSignUp}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}
