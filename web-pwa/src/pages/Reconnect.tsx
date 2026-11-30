import { useEffect, useRef, useState, type FormEvent } from "react";
import type { User } from "firebase/auth";
import type { Device } from "../types";
import { useI18n } from "../i18n/I18nContext";
import { web } from "../i18n/web";
import { openDevice, supportsReconnect } from "../lib/reconnectBluetooth";
import { listDevices, provisionExistingDevice } from "../lib/telemetry";

export function Reconnect({ user, device, onClose, onJoined }: {
  user: User; device: Device; onClose: () => void; onJoined: () => void;
}) {
  const { lang } = useI18n();
  const c = web[lang];
  const transport = useRef<Awaited<ReturnType<typeof openDevice>>>();
  const attempt = useRef<AbortController>();
  const [options, setOptions] = useState<string[]>();
  const [ssid, setSsid] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => attempt.current?.abort(), []);

  async function scan() {
    if (busy || device.is_owner !== true) return;
    attempt.current?.abort();
    const controller = new AbortController();
    attempt.current = controller;
    setBusy(true);
    setFailed(false);
    setOptions(undefined);
    try {
      transport.current = await openDevice(device.device_id, controller.signal);
      const networks = await transport.current.scan();
      if (controller.signal.aborted) return;
      setOptions(networks);
      setSsid(networks[0] ?? "");
    } catch {
      controller.abort();
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const controller = attempt.current;
    const link = transport.current;
    if (device.is_owner !== true || !controller || !link?.connected() || busy || !ssid) return;
    setBusy(true);
    setFailed(false);
    try {
      const devices = await listDevices(user, controller.signal);
      if (!devices.some((item) => item.device_id === device.device_id && item.is_owner === true) || !link.connected()) {
        throw new Error("Device ownership or Bluetooth connection unavailable");
      }
      const result = await provisionExistingDevice(user, device, controller.signal);
      if (result.deviceId !== device.device_id || !/^[a-f0-9]{64}$/.test(result.deviceKey)) throw new Error("Invalid provisioning response");
      await link.join(ssid, password, result.deviceKey);
      if (!controller.signal.aborted) onJoined();
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      setPassword("");
      setBusy(false);
    }
  }

  return (
    <section className="panel history reconnect-panel" aria-label={c.reconnect}>
      <div className="split"><h2>{c.reconnect}</h2><button type="button" className="button secondary" onClick={onClose}>{c.reconnectClose}</button></div>
      {supportsReconnect() && <>
        <button type="button" className="button secondary" disabled={busy} onClick={() => void scan()}>{c.bluetoothScan}</button>
        {options && options.length > 0 && <form onSubmit={join}>
          <label>{c.wifiNetwork} <select value={ssid} onChange={(event) => setSsid(event.target.value)} disabled={busy}>
            {options.map((option) => <option key={option}>{option}</option>)}
          </select></label>
          <label>{c.wifiPassword} <input type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="off" disabled={busy} /></label>
          <button className="button primary" disabled={busy || !ssid}>{c.wifiJoin}</button>
        </form>}
        {options?.length === 0 && <p role="status">{c.noWifi}</p>}
        {busy && <p role="status">{c.loading}</p>}
        {failed && <p role="alert">{c.reconnectFailed}</p>}
      </>}
      <p>{c.androidReconnect}</p>
    </section>
  );
}
