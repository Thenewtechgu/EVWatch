import { useState, type FormEvent } from "react";
import { signOut, type User } from "firebase/auth";
import { useI18n } from "../i18n/I18nContext";
import { auth } from "../lib/firebase";
import { saveProfilePhone, TelemetryError } from "../lib/telemetry";

const copy = {
  en: {
    title: "Add your phone number",
    detail: "People use it to find you when they share an EVWatch device. No SMS is sent, and you can change it later.",
    phone: "Phone number", save: "Save and continue", signOut: "Sign out",
    invalid: "Enter a valid phone number, such as 0912 345 678 or +84 912 345 678.",
    taken: "This phone number is already used by another EVWatch account.",
    failed: "Couldn’t save your phone number. Check your connection and try again.",
  },
  vi: {
    title: "Thêm số điện thoại",
    detail: "Người khác dùng số này để tìm bạn khi chia sẻ thiết bị EVWatch. Không gửi SMS và bạn có thể đổi sau.",
    phone: "Số điện thoại", save: "Lưu và tiếp tục", signOut: "Đăng xuất",
    invalid: "Nhập số điện thoại hợp lệ, ví dụ 0912 345 678 hoặc +84 912 345 678.",
    taken: "Số điện thoại này đã được một tài khoản EVWatch khác sử dụng.",
    failed: "Không thể lưu số điện thoại. Kiểm tra kết nối và thử lại.",
  },
};

/** Asks for the account's phone number once (also used to change it). */
export function PhoneLinkPage({ user, current, onSaved, onCancel }: {
  user: User; current?: string | null; onSaved: (phone: string) => void; onCancel?: () => void;
}) {
  const { lang } = useI18n();
  const c = copy[lang];
  const [phone, setPhone] = useState(current ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await saveProfilePhone(user, phone));
    } catch (failure) {
      const status = failure instanceof TelemetryError ? failure.status : 0;
      setError(status === 400 ? c.invalid : status === 409 ? c.taken : c.failed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center">
      <form className="panel" style={{ maxWidth: 420, width: "100%" }} onSubmit={save}>
        <h1>{c.title}</h1>
        <p>{c.detail}</p>
        <label>{c.phone}<input type="tel" autoComplete="tel" required value={phone} disabled={busy}
          onChange={(event) => setPhone(event.target.value)} /></label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy || !phone.trim()}>{c.save}</button>
        {onCancel
          ? <button className="button secondary" type="button" onClick={onCancel}>{lang === "vi" ? "Hủy" : "Cancel"}</button>
          : <button className="button secondary" type="button" onClick={() => void signOut(auth)}>{c.signOut}</button>}
      </form>
    </main>
  );
}
