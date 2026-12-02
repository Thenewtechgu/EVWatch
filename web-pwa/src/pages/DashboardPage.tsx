import { useCallback, useEffect, useRef, useState } from "react";
import { signOut, type User } from "firebase/auth";
import { Activity, CircleAlert, Thermometer, Wind } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Reconnect } from "./Reconnect";
import { PhoneLinkPage } from "./PhoneLinkPage";
import { FamilySharing, ShareInbox } from "./FamilySharing";
import { Header } from "../components";
import { useI18n } from "../i18n/I18nContext";
import { web } from "../i18n/web";
import { auth } from "../lib/firebase";
import { accessLost, chart, charging, listDevices, setCharging, snapshotReading, telemetryConfigured } from "../lib/telemetry";
import { keepHistory, keepReading, keepRelay, liveStatus, offlineAfterMs, savedWindow } from "../lib/liveTelemetry";
import { forgetDevice, restoreTelemetry, saveDevices, savedDevices, savedSelection, saveSelection, saveTelemetry } from "../lib/offlineCache";
import { watchDashboard } from "../lib/watchDashboard";
import type { Device, Range, Reading } from "../types";

const ranges: Range[] = ["hour", "day", "week", "two_weeks"];
const metrics = [
  { field: "temp", label: "battery", unit: "°C", icon: Thermometer },
  { field: "r_temp", label: "ambient", unit: "°C", icon: Thermometer },
  { field: "mq135", label: "gas", unit: "", icon: Wind },
  { field: "tvocs", label: "voc", unit: "ppb", icon: Wind },
] as const;

const chartMetrics = metrics.filter((metric) => metric.field !== "r_temp");
type Metric = (typeof chartMetrics)[number]["field"];
type HistoryControls = { range: Range; setRange: (range: Range) => void; metric: Metric; setMetric: (metric: Metric) => void; points?: Reading[]; stale: boolean };

function History({ points, range, setRange, metric, setMetric, stale }: HistoryControls) {
  const { lang } = useI18n();
  const c = web[lang];
  const selected = metrics.find((m) => m.field === metric) ?? metrics[0];
  const date = new Intl.DateTimeFormat(lang, range === "hour" || range === "day"
    ? { hour: "2-digit", minute: "2-digit", ...(range === "hour" && { second: "2-digit" }) }
    : { month: "short", day: "numeric" });
  const timeLabel = (value: number) => date.format(value * 1000);
  const hasPoints = Boolean(points?.length);
  const windowDate = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });

  return (
    <section className="panel history">
      <div className="split history-header">
        <h2>{c.history}</h2>
        <div className="metric-options" role="group" aria-label={c.metric}>
          {chartMetrics.map(({ field, label }) => (
            <button key={field} type="button" aria-pressed={field === metric} onClick={() => setMetric(field)}>
              {field === "temp" ? c.temperature : c[label]}
            </button>
          ))}
        </div>
      </div>
      <div className="range">{ranges.map((r) => <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}>{c[r]}</button>)}</div>
      {stale && points?.length ? <p className="reading-meta">
        {c.savedWindow} · {windowDate.format(points[0].ts_epoch * 1000)} – {windowDate.format(points.at(-1)!.ts_epoch * 1000)}
      </p> : null}
      {hasPoints ? (
        <div className="chart" role="group" aria-label={metric === "temp" ? c.temperature : c[selected.label]}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={points} margin={{ top: 15, right: 14, bottom: 6, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="ts_epoch" type="number" domain={["dataMin", "dataMax"]} tickFormatter={timeLabel} tick={{ fill: "var(--muted)", fontSize: 13 }} minTickGap={26} />
              <YAxis width={57} tick={{ fill: "var(--muted)", fontSize: 13 }} domain={["auto", "auto"]} />
              <Tooltip labelFormatter={(value) => timeLabel(Number(value))} contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: 8 }} formatter={(value: number) => [new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(value) + (selected.unit ? " " + selected.unit : "")]} />
              <Legend />
              <Line type="monotone" name={c[selected.label]} dataKey={selected.field} stroke="var(--chart-primary)" strokeWidth={3.5} dot={points!.length < 3} isAnimationActive={false} />
              {metric === "temp" && <Line type="monotone" name={c.ambient} dataKey="r_temp" stroke="var(--chart-secondary)" strokeWidth={3} strokeDasharray="7 4" dot={points!.length < 3} isAnimationActive={false} />}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : <p className="empty" role="status">{c.noReadings}</p>}
    </section>
  );
}

function DeviceTelemetry({ user, device, refresh, verified, onDenied, onReconnect }: {
  user: User; device: Device; refresh: number; verified: boolean; onDenied: (id: string) => void; onReconnect: () => void;
}) {
  const { lang } = useI18n();
  const c = web[lang];
  const [range, setRange] = useState<Range>("hour");
  const [selectedMetric, setMetric] = useState<Metric>();
  const [state, setState] = useState(() => restoreTelemetry(user.uid, device.device_id));
  const [reconnect, setReconnect] = useState(false);
  const [openedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  const [commandPending, setCommandPending] = useState(false);
  const [commandFailed, setCommandFailed] = useState(false);
  const command = useRef<AbortController | null>(null);
  const commandRevision = useRef(0);
  const deviceId = device.device_id;
  const canControl = verified && device.can_control_charger === true;
  const canReconnect = device.is_owner === true;

  useEffect(() => { saveTelemetry(user.uid, deviceId, state); }, [user.uid, deviceId, state.gauges, state.sampledAt, state.air, state.history, state.sampleSource, state.timestampSource, state.unavailable]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => () => command.current?.abort(), [canControl]);

  useEffect(() => watchDashboard(async (signal) => {
    try {
      const revision = commandRevision.current;
      const result = await charging(user, deviceId, signal);
      if (signal.aborted || command.current || revision !== commandRevision.current) return 2_000;
      setState((previous) => keepRelay(keepReading(previous, snapshotReading(result)), result, Date.now()));
      return 2_000;  // Sensors and relay state refresh every 2 seconds.
    } catch (error) {
      if (!signal.aborted) {
        if (accessLost(error)) onDenied(deviceId);
        else setState((previous) => ({ ...previous, relayFailed: true }));
      }
      return 5_000;
    }
  }), [user, deviceId, refresh, canControl, onDenied]);

  useEffect(() => watchDashboard(async (signal) => {
    try {
      const points = await chart(user, deviceId, range, signal);
      if (signal.aborted) return 30_000;
      setState((previous) => keepHistory(range === "hour" ? keepReading(previous, points.at(-1)) : previous, range, points));
    } catch (error) {
      if (!signal.aborted) {
        if (accessLost(error)) onDenied(deviceId);
        else setState((previous) => ({ ...previous, historyFailed: true }));
      }
    }
    return 30_000;
  }), [user, deviceId, range, refresh, onDenied]);

  const hasHistory = Object.values(state.history).some((points) => points?.length);
  const checkedRange = state.historyCurrent[range] === false;
  useEffect(() => {
    if (hasHistory || !checkedRange || range === "two_weeks") return;
    const controller = new AbortController();
    chart(user, deviceId, "two_weeks", controller.signal).then((points) => {
      if (!controller.signal.aborted) setState((previous) => keepHistory(previous, "two_weeks", points));
    }).catch((error) => {
      if (!controller.signal.aborted && accessLost(error)) onDenied(deviceId);
    });
    return () => controller.abort();
  }, [user, deviceId, hasHistory, checkedRange, range, refresh, onDenied]);

  const live = liveStatus(state, now, openedAt, canControl);
  const status = state.air?.status;
  const statusLabel = status === 1 ? c.normal : status === 2 ? c.warning : status === 3 ? c.danger : c.unknown;
  const temperaturesUnavailable = state.unavailable?.includes("temp") && state.unavailable.includes("r_temp");
  const metric = selectedMetric ?? (temperaturesUnavailable
    ? (state.unavailable?.includes("mq135") ? "tvocs" : "mq135") : "temp");
  const displayedHistory = savedWindow(state, range, metric);
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "medium" });

  async function changeCharging(enabled: boolean) {
    const current = liveStatus(state, Date.now(), openedAt, canControl);
    if (!canControl || command.current || (enabled && (!current.canStart || reconnect))) return;
    const controller = new AbortController();
    command.current = controller;
    commandRevision.current += 1;
    setCommandPending(true);
    setCommandFailed(false);
    try {
      const result = await setCharging(user, deviceId, enabled, enabled ? current.session : null, controller.signal);
      if (controller.signal.aborted) return;
      setState((previous) => keepRelay(keepReading(previous, snapshotReading(result)), result, Date.now()));
    } catch {
      if (!controller.signal.aborted) {
        setCommandFailed(true);
        setState((previous) => ({ ...previous, relayFailed: true }));
      }
    } finally {
      if (command.current === controller) command.current = null;
      commandRevision.current += 1;
      setCommandPending(false);
    }
  }

  const showSaved = state.saved || !live.freshTelemetry;
  return (
    <>
      <section className="panel charger-panel">
        <div>
          <h2>{c.charger}</h2>
          <p role="status">{live.feedback === null ? c.chargerUnknown
            : live.feedback ? (live.contactVerified ? c.chargerOn : c.chargerOnUnverified)
            : (live.contactVerified ? c.chargerOff : c.chargerOffUnverified)}</p>
          {live.relayFault && <p className="error" role="status">{c.relayFault}</p>}
          {live.cutoff && <p className="error" role="status">{c.chargerCutoff}</p>}
          {live.session && !live.cutoff && !live.relayFault && live.feedback === false &&
            state.relay?.response.ready === false && <p role="status">{c.chargerBlocked}</p>}
          {live.queued && <p role="status">{c.chargerQueued}</p>}
          {state.relay?.response.selfTest && <p role="status" className={state.relay.response.selfTest === "pass" ? undefined : "error"}>
            {state.relay.response.selfTest === "pass" ? c.selfTestPassed
              : c.selfTestFailed + " " + state.relay.response.selfTest.replace(/,/g, ", ").replace(/_/g, " ")}
          </p>}
          {commandFailed && <p className="error" role="alert">{c.chargerCommandFailed}</p>}
        </div>
        {canControl && <div className="actions">
          <button className="button primary" type="button" disabled={!live.canStart || commandPending || reconnect} onClick={() => void changeCharging(true)}>{c.turnOn}</button>
          <button className="button secondary" type="button" disabled={commandPending} onClick={() => void changeCharging(false)}>{c.turnOff}</button>
        </div>}
      </section>
      <section className="panel air-status">
        <div>
          <h2><Wind size={20} aria-hidden="true" />{c.airStatus}</h2>
          <p className="reading-meta">{state.sampledAt !== undefined ? (state.timestampSource === "server" ? c.receivedAt : c.updated) + " · " + date.format(state.sampledAt) : c.waitingForReadings}</p>
        </div>
        <div className="telemetry-badges">
          {state.sampleSource === "ble" && <span className="tag">{c.viaPhoneBluetooth}</span>}
          <span className="tag" role="status" data-connection={live.connection}>{c[live.connection]}</span>
          <strong className="tag" data-status={status} role="status">{status ? statusLabel : c.waitingForStatus}</strong>
          {state.sampledAt !== undefined && (showSaved || !live.freshTelemetry) && <span className="tag">{c.staleReadings}</span>}
        </div>
      </section>
      {live.connection === "offline" && <p className="connection-warning" role="status"><CircleAlert size={20} aria-hidden="true" />{c.deviceOffline}</p>}
      {canReconnect && live.connection !== "online" && !reconnect &&
        <button type="button" className="button secondary" onClick={() => setReconnect(true)}>{c.reconnect}</button>}
      {canReconnect && reconnect && <Reconnect user={user} device={device}
        onClose={() => setReconnect(false)}
        onJoined={() => {
          setState((previous) => ({ ...previous, relay: undefined, relayFailed: true }));
          setReconnect(false);
          onReconnect();
        }} />}
      <div className="metric-grid">
        {metrics.map(({ field, label, unit, icon: Icon }) => {
          const gauge = state.unavailable?.includes(field) ? undefined : state.gauges[field];
          return <article className="panel metric" key={field}><Icon size={20} /><h2>{c[label]}</h2>
            <strong>{gauge ? number.format(gauge.value) : c.unavailable} {gauge && <small>{unit}</small>}</strong>
          </article>;
        })}
      </div>
      <History range={range} setRange={setRange} metric={metric} setMetric={setMetric} points={displayedHistory.points}
        stale={showSaved || state.historyFailed || displayedHistory.saved} />
    </>
  );
}

export function DashboardPage({ user, phone, onPhoneChanged }: {
  user: User; phone: string | null; onPhoneChanged: (phone: string) => void;
}) {
  const [editingPhone, setEditingPhone] = useState(false);
  const { lang } = useI18n();
  const c = web[lang];
  const [devices, setDevices] = useState<Device[] | undefined>(() => savedDevices(user.uid));
  const [device, setDevice] = useState(() => {
    const selectedId = savedSelection(user.uid);
    return devices?.find((item) => item.device_id === selectedId)?.device_id ?? devices?.[0]?.device_id ?? "";
  });
  useEffect(() => { if (device) saveSelection(user.uid, device); }, [user.uid, device]);
  const [verified, setVerified] = useState(false);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [signOutFailed, setSignOutFailed] = useState(false);
  const onDenied = useCallback((id: string) => {
    forgetDevice(user.uid, id);
    saveDevices(user.uid, (savedDevices(user.uid) ?? []).filter((entry) => entry.device_id !== id));
    setDevices((entries) => entries?.filter((entry) => entry.device_id !== id));
    setDevice((current) => current === id ? "" : current);
    setRefresh((value) => value + 1);
  }, [user.uid]);
  const selected = devices?.find((entry) => entry.device_id === device);
  useEffect(() => {
    if (!telemetryConfigured) return;
    return watchDashboard(async (signal) => {
      try {
        const list = await listDevices(user, signal);
        if (!signal.aborted) {
          saveDevices(user.uid, list);
          setDevices(list);
          setFailed(false);
          setVerified(true);
          setDevice((current) => list.some((entry) => entry.device_id === current) ? current : list[0]?.device_id ?? "");
        }
      } catch (error) {
        if (!signal.aborted) {
          if (accessLost(error)) {
            saveDevices(user.uid, []);
            setDevice("");
            setDevices([]);
          }
          setVerified(false);
          setFailed(true);
        }
      }
      return 30_000;
    });
  }, [user, refresh]);

  if (editingPhone) {
    return <PhoneLinkPage user={user} current={phone} onCancel={() => setEditingPhone(false)}
      onSaved={(saved) => { onPhoneChanged(saved); setEditingPhone(false); }} />;
  }
  return (
    <>
      <Header>
        <a className="home-link" href="#">{c.home}</a>
        <button className="button secondary" onClick={() => {
          void signOut(auth).then(() => { location.hash = ""; }).catch(() => setSignOutFailed(true));
        }}>{c.signOut}</button>
      </Header>
      <main className="frame dashboard">
        <div className="split dashboard-title">
          <h1>{c.dashboard}</h1>
        </div>
        {signOutFailed && <p className="error" role="alert">{lang === "vi" ? "Không thể đăng xuất. Hãy thử lại." : "Couldn’t sign out. Try again."}</p>}
        {failed && <p className="error" role="alert">{c.requestError}</p>}
        {telemetryConfigured && <ShareInbox user={user} onAccepted={() => setRefresh((value) => value + 1)} />}
        <section className="panel paired-devices">
          {!telemetryConfigured ? <p role="status">{c.config}</p>
            : !devices ? !failed && <p role="status">{c.loading}</p>
            : !devices.length ? <div className="empty"><Activity size={30} /><h3>{c.noDevices}</h3><p>{c.phoneDetail}</p></div>
            : devices.length === 1 ? <h2>{devices[0].name || devices[0].device_id}</h2>
            : <label className="device"><span>{c.device}</span>
              <select value={device} onChange={(event) => setDevice(event.target.value)}>
                {devices.map((entry) => <option key={entry.device_id} value={entry.device_id}>
                  {entry.name || entry.device_id}{entry.is_owner === false ? " · " + c.sharedDevice : ""}
                </option>)}
              </select>
            </label>}
          {selected?.is_owner === false && <span className="tag">{c.sharedDevice}</span>}
          {selected?.is_owner === true && <FamilySharing key={selected.device_id} user={user} deviceId={selected.device_id} onDenied={onDenied} />}
        </section>
        {selected && <DeviceTelemetry key={selected.device_id} user={user} device={selected} refresh={refresh} verified={verified} onDenied={onDenied} onReconnect={() => setRefresh((value) => value + 1)} />}
        <section className="panel account">
          <h2>{c.account}</h2>
          <p>{c.phoneNumber}: {phone ?? c.unavailable}</p>
          <button className="button secondary" type="button" onClick={() => setEditingPhone(true)}>{c.changePhone}</button>
        </section>
      </main>

    </>
  );
}
