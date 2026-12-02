import { useEffect, useRef, useState, type FormEvent } from "react";
import type { User } from "firebase/auth";
import { useI18n } from "../i18n/I18nContext";
import {
  accessLost, cancelShare, findShareRecipient, incomingShares, listShares, respondToShare, setShare, TelemetryError,
  type DeviceShare, type IncomingShare, type PendingShare, type ShareRecipient,
} from "../lib/telemetry";

const copy = {
  en: {
    title: "Manage device access", contact: "Email or phone number", search: "Find account",
    hint: "Use their verified email or phone number, such as 0912 345 678 or +84 912 345 678.",
    noMatch: "No matching account. Ask them to sign in to EVWatch once with this verified email or phone number.",
    invalidContact: "Enter a valid email or phone number.", limited: "Too many searches. Try again later.",
    account: "EVWatch account", confirm: "Confirm and send request", sent: "Request sent. Access starts when they accept.",
    view: "View readings only", control: "Allow charger control", permission: "Permission",
    revoke: "Revoke access", cancel: "Cancel request", awaiting: "Waiting for acceptance",
    failed: "Couldn’t update sharing. Try again.", requests: "Incoming share requests",
    accept: "Accept", decline: "Decline", unavailable: "This request has expired or was changed.",
    sharedWith: "Shared users", noShares: "No shared users.",
  },
  vi: {
    title: "Quản lý quyền truy cập thiết bị", contact: "Email hoặc số điện thoại", search: "Tìm tài khoản",
    hint: "Dùng email đã xác minh hoặc số điện thoại của họ, ví dụ 0912 345 678 hoặc +84 912 345 678.",
    noMatch: "Không tìm thấy tài khoản. Nhờ người nhận đăng nhập EVWatch một lần bằng email đã xác minh hoặc số điện thoại này.",
    invalidContact: "Nhập email hoặc số điện thoại hợp lệ.", limited: "Bạn đã tìm quá nhiều lần. Hãy thử lại sau.",
    account: "Tài khoản EVWatch", confirm: "Xác nhận và gửi yêu cầu", sent: "Đã gửi yêu cầu. Quyền truy cập có hiệu lực khi người nhận đồng ý.",
    view: "Chỉ xem dữ liệu", control: "Cho phép điều khiển bộ sạc", permission: "Quyền truy cập",
    revoke: "Thu hồi quyền", cancel: "Hủy yêu cầu", awaiting: "Đang chờ chấp nhận",
    failed: "Không thể cập nhật quyền chia sẻ. Hãy thử lại.", requests: "Yêu cầu chia sẻ đến",
    accept: "Chấp nhận", decline: "Từ chối", unavailable: "Yêu cầu đã hết hạn hoặc đã thay đổi.",
    sharedWith: "Người dùng được chia sẻ", noShares: "Chưa chia sẻ với ai.",
  },
};

export function FamilySharing({ user, deviceId, onDenied }: {
  user: User; deviceId: string; onDenied: (deviceId: string) => void;
}) {
  const { lang } = useI18n();
  const c = copy[lang];
  const mutation = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [contact, setContact] = useState("");
  const [recipient, setRecipient] = useState<ShareRecipient | null>();
  const [control, setControl] = useState(false);
  const [shares, setShares] = useState<DeviceShare[]>([]);
  const [pending, setPending] = useState<PendingShare[]>([]);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<"invalidContact" | "limited" | "sent" | "failed">();

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    if (!open) return;
    const load = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function update() {
      try {
        const result = await listShares(user, deviceId, load.signal);
        if (load.signal.aborted) return;
        setShares(result.shares);
        setPending(result.pending ?? []);
      } catch (error) {
        if (load.signal.aborted) return;
        if (accessLost(error)) onDenied(deviceId);
        else setMessage("failed");
      } finally {
        if (!load.signal.aborted) timer = setTimeout(update, 10_000);
      }
    }
    void update();
    return () => { load.abort(); clearTimeout(timer); };
  }, [user, deviceId, open, onDenied, revision]);

  async function perform(operation: (signal: AbortSignal) => Promise<void>) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(true);
    setMessage(undefined);
    try {
      await operation(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (accessLost(error)) onDenied(deviceId);
      else if (error instanceof TelemetryError && error.status === 400) setMessage("invalidContact");
      else if (error instanceof TelemetryError && error.status === 429) setMessage("limited");
      else setMessage("failed");
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function search(event: FormEvent) {
    event.preventDefault();
    setRecipient(undefined);
    void perform(async (signal) => {
      const { recipient } = await findShareRecipient(user, deviceId, contact.trim(), signal);
      if (!signal.aborted) setRecipient(recipient);
    });
  }

  function update(uid: string, permission: boolean | null, isNew = false) {
    void perform(async (signal) => {
      await setShare(user, deviceId, uid, permission, signal);
      if (signal.aborted) return;
      if (isNew) {
        setRecipient(undefined);
        setContact("");
        setControl(false);
        setMessage("sent");
      }
      setRevision((value) => value + 1);
    });
  }

  return (
    <div className="family-sharing">
      <button className="button secondary" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{c.title}</button>
      {open && <section className="panel family-panel" aria-label={c.title}>
        <p>{c.hint}</p>
        <form onSubmit={search}>
          <label>{c.contact}<input required maxLength={254} value={contact} disabled={busy} onChange={(event) => {
            setContact(event.target.value); setRecipient(undefined); setMessage(undefined); setControl(false);
          }} /></label>
          <button className="button secondary" disabled={busy || !contact.trim()}>{c.search}</button>
        </form>
        {recipient === null && <p role="status">{c.noMatch}</p>}
        {recipient && <div className="family-actions">
          <strong>{recipient.name || c.account}</strong>
          <label>{c.permission}<select value={String(control)} onChange={(event) => setControl(event.target.value === "true")}>
            <option value="false">{c.view}</option><option value="true">{c.control}</option>
          </select></label>
          <button className="button primary" type="button" disabled={busy} onClick={() => update(recipient.uid, control, true)}>{c.confirm}</button>
        </div>}
        {pending.length > 0 && <ul>{pending.map((entry) => (
          <li key={entry.recipient_uid}>
            <span>{entry.recipient_name || c.account} · {entry.can_control_charger ? c.control : c.view} · {c.awaiting}</span>
            <button className="button secondary" type="button" disabled={busy} onClick={() => void perform(async (signal) => {
              await cancelShare(user, deviceId, entry.recipient_uid, signal);
              if (!signal.aborted) setRevision((value) => value + 1);
            })}>{c.cancel}</button>
          </li>
        ))}</ul>}
        <h3>{c.sharedWith}</h3>
        {!busy && !message && shares.length === 0 && <p>{c.noShares}</p>}
        {shares.length > 0 && <ul>{shares.map((share) => (
          <li key={share.recipient_uid}>
            <strong>{share.recipient_name || c.account}</strong>
            <select aria-label={`${c.permission} · ${share.recipient_name || c.account}`} disabled={busy}
              value={String(share.can_control_charger)} onChange={(event) => update(share.recipient_uid, event.target.value === "true")}>
              <option value="false">{c.view}</option><option value="true">{c.control}</option>
            </select>
            <button className="button secondary" disabled={busy} type="button" onClick={() => update(share.recipient_uid, null)}>{c.revoke}</button>
          </li>
        ))}</ul>}
        {message && <p className={message === "sent" ? undefined : "error"} role="status">{c[message]}</p>}
      </section>}
    </div>
  );
}

export function ShareInbox({ user, onAccepted }: { user: User; onAccepted: () => void }) {
  const { lang } = useI18n();
  const c = copy[lang];
  const [requests, setRequests] = useState<IncomingShare[]>([]);
  const [busy, setBusy] = useState<string>();
  const [message, setMessage] = useState<"unavailable" | "failed">();
  const [revision, setRevision] = useState(0);
  const mutation = useRef<AbortController | null>(null);

  useEffect(() => () => mutation.current?.abort(), []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const result = await incomingShares(user, controller.signal);
        if (!controller.signal.aborted) setRequests(result);
      } catch (error) {
        if (!controller.signal.aborted && accessLost(error)) setRequests([]);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(check, 10_000);
      }
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [user, revision]);

  async function respond(id: string, accept: boolean) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setBusy(id);
    setMessage(undefined);
    try {
      await respondToShare(user, id, accept, controller.signal);
      if (controller.signal.aborted) return;
      setRequests((entries) => entries.filter((entry) => entry.id !== id));
      if (accept) onAccepted();
    } catch (error) {
      if (controller.signal.aborted) return;
      setMessage(error instanceof TelemetryError && error.status === 409 ? "unavailable" : "failed");
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) {
        setBusy(undefined);
        setRevision((value) => value + 1);
      }
    }
  }

  if (!requests.length && !message) return null;
  return (
    <section className="panel family-panel" aria-label={c.requests}>
      <h2>{c.requests}</h2>
      <ul>{requests.map((entry) => (
        <li key={entry.id}>
          <div><strong>{entry.device_name}</strong><p>{entry.sender_name || c.account} · {entry.can_control_charger ? c.control : c.view}</p></div>
          <div className="actions">
            <button className="button secondary" type="button" disabled={Boolean(busy)} onClick={() => void respond(entry.id, false)}>{c.decline}</button>
            <button className="button primary" type="button" disabled={Boolean(busy)} onClick={() => void respond(entry.id, true)}>{c.accept}</button>
          </div>
        </li>
      ))}</ul>
      {message && <p className="error" role="alert">{c[message]}</p>}
    </section>
  );
}
