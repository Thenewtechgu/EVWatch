import { useEffect, useState } from "react";
import { signOut, type User } from "firebase/auth";
import { Activity, CircleAlert, RefreshCw, Thermometer, Wind } from "lucide-react";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Header } from "../components";
import { useI18n } from "../i18n/I18nContext";
import { web } from "../i18n/web";
import { auth } from "../lib/firebase";
import { chart, latestSnapshot, listDevices, telemetryConfigured } from "../lib/telemetry";
import type { Device, Range, Reading } from "../types";

const ranges: Range[] = ["hour", "day", "week", "two_weeks"];
const metrics = [
  { field: "temp", label: "battery", unit: "°C", icon: Thermometer },
  { field: "r_temp", label: "ambient", unit: "°C", icon: Thermometer },
  { field: "mq135", label: "gas", unit: "", icon: Wind },
  { field: "tvocs", label: "voc", unit: "ppb", icon: Wind },
] as const;

const livePollMs = 5_000;
const offlineAfterMs = 30_000;

function getAirStatus({ mq135, tvocs }: Reading): number | null {
  // Match the Android gas sensor thresholds.
  if ((mq135 !== null && mq135 > 1000) || (tvocs !== null && tvocs > 3000)) return 3;
  if ((mq135 !== null && mq135 >= 750) || (tvocs !== null && tvocs > 1500)) return 2;
  return mq135 !== null && tvocs !== null ? 1 : null;
}

function useSeries(user: User, device: string, range: Range, refresh: number, includeSnapshot = false) {
  const [state, setState] = useState<{ points?: Reading[]; latest?: Reading; air?: { timestamp: number; status: number }; error: boolean }>({ error: false });

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    function receiveReading(reading: Reading | null | undefined) {
      if (!active || !includeSnapshot || !reading) return;
      const status = getAirStatus(reading);
      setState((previous) => ({
        ...previous,
        latest: !previous.latest || reading.ts_epoch >= previous.latest.ts_epoch ? reading : previous.latest,
        air: status !== null && (!previous.air || reading.ts_epoch >= previous.air.timestamp)
          ? { timestamp: reading.ts_epoch, status }
          : previous.air,
      }));
    }

    async function update() {
      try {
        const history = chart(user, device, range, controller.signal).then(
          (points) => {
            if (active) setState((previous) => ({ ...previous, points, error: false }));
            receiveReading(points.at(-1));
          },
          () => {
            if (active) setState((previous) => ({ ...previous, error: true }));
          },
        );
        const snapshot = includeSnapshot
          ? latestSnapshot(user, device, controller.signal).then(receiveReading)
          : undefined;
        await Promise.allSettled([history, snapshot]);
      } finally {
        if (active) timer = setTimeout(update, includeSnapshot ? livePollMs : 30_000);
      }
    }
    void update();
    return () => {
      active = false;
      controller.abort();
      clearTimeout(timer);
    };
  }, [user, device, range, refresh, includeSnapshot]);
  return state;
}

type Controls = ReturnType<typeof useSeries>;

const chartMetrics = metrics.filter((metric) => metric.field !== "r_temp");
type Metric = (typeof chartMetrics)[number]["field"];
type HistoryControls = { range: Range; setRange: (range: Range) => void; metric: Metric; setMetric: (metric: Metric) => void; offline: boolean };

function History({ series, range, setRange, metric, setMetric, offline }: HistoryControls & { series: Controls }) {
  const { lang } = useI18n();
  const c = web[lang];
  const selected = metrics.find((m) => m.field === metric) ?? metrics[0];
  const date = new Intl.DateTimeFormat(lang, range === "hour" || range === "day"
    ? { hour: "2-digit", minute: "2-digit", ...(range === "hour" && { second: "2-digit" }) }
    : { month: "short", day: "numeric" });
  const timeLabel = (value: number) => date.format(value * 1000);
  const hasPoints = series.points?.some((point) => point[metric] != null || (metric === "temp" && point.r_temp != null));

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
      {series.error && range !== "hour" && <p role="alert" className="error">{c.requestError}</p>}
      {hasPoints ? (
        <div className="chart" role="group" aria-label={metric === "temp" ? c.temperature : c[selected.label]}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series.points} margin={{ top: 15, right: 14, bottom: 6, left: 0 }}>
              <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
              <XAxis dataKey="ts_epoch" type="number" domain={["dataMin", "dataMax"]} tickFormatter={timeLabel} tick={{ fill: "var(--muted)", fontSize: 13 }} minTickGap={26} />
              <YAxis width={57} tick={{ fill: "var(--muted)", fontSize: 13 }} domain={["auto", "auto"]} />
              <Tooltip labelFormatter={(value) => timeLabel(Number(value))} contentStyle={{ background: "var(--surface)", borderColor: "var(--line)", borderRadius: 8 }} formatter={(value: number) => [new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(value) + (selected.unit ? " " + selected.unit : "")]} />
              <Legend />
              <Line type="monotone" name={c[selected.label]} dataKey={selected.field} stroke="var(--chart-primary)" strokeWidth={3.5} dot={series.points!.length < 3} isAnimationActive={false} />
              {metric === "temp" && <Line type="monotone" name={c.ambient} dataKey="r_temp" stroke="var(--chart-secondary)" strokeWidth={3} strokeDasharray="7 4" dot={series.points!.length < 3} isAnimationActive={false} />}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (!series.error || range === "hour") && <p className="empty" role="status">{
        range === "hour" && !offline ? c.waitingForReadings : series.points || offline ? c.noReadings : c.loading
      }</p>}
    </section>
  );
}

function DeviceTelemetry({ user, device, refresh }: { user: User; device: string; refresh: number }) {
  const { lang } = useI18n();
  const c = web[lang];
  const [range, setRange] = useState<Range>("hour");
  const [metric, setMetric] = useState<Metric>("temp");
  const recent = useSeries(user, device, "hour", refresh, true);
  const latest = recent.latest;
  const [openedAt] = useState(Date.now);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const offline = now - (latest ? latest.ts_epoch * 1000 : openedAt) >= offlineAfterMs;
  const historyControls = { range, setRange, metric, setMetric, offline };
  const status = recent.air?.status;
  const statusLabel = status === 1 ? c.normal : status === 2 ? c.warning : status === 3 ? c.danger : c.unknown;
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "medium" });

  return (
    <>
      <section className="panel air-status">
        <div>
          <h2><Wind size={20} aria-hidden="true" />{c.airStatus}</h2>
          <p className="reading-meta">{latest ? c.updated + " · " + date.format(latest.ts_epoch * 1000) : offline ? c.noDeviceReading : c.waitingForReadings}</p>
        </div>
        <strong className="tag" data-status={status} role="status">
          {status ? statusLabel : offline ? c.unknown : c.waitingForStatus}
        </strong>
      </section>
      {offline && <p className="connection-warning" role="alert"><CircleAlert size={20} aria-hidden="true" />{c.connectionLost}</p>}

      <div className="metric-grid">
        {metrics.map(({ field, label, unit, icon: Icon }) => {
          const value = latest?.[field];
          return <article className="panel metric" key={field}><Icon size={20} /><h2>{c[label]}</h2>
            <strong>{value == null ? "—" : number.format(value)} {value != null && <small>{unit}</small>}</strong>
          </article>;
        })}
      </div>
      {range === "hour"
        ? <History series={recent} {...historyControls} />
        : <RangeHistory key={range} user={user} device={device} refresh={refresh} {...historyControls} />}
    </>
  );
}

function RangeHistory({ user, device, refresh, ...controls }: HistoryControls & { user: User; device: string; refresh: number }) {
  const series = useSeries(user, device, controls.range, refresh);
  return <History series={series} {...controls} />;
}

export function DashboardPage({ user }: { user: User }) {
  const { lang } = useI18n();
  const c = web[lang];
  const [devices, setDevices] = useState<Device[]>();
  const [device, setDevice] = useState("");
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [signOutFailed, setSignOutFailed] = useState(false);
  useEffect(() => {
    if (!telemetryConfigured) return;
    const controller = new AbortController();
    listDevices(user, controller.signal).then((list) => {
      if (controller.signal.aborted) return;
      setDevices(list);
      setFailed(false);
      setDevice((current) => list.some((entry) => entry.device_id === current) ? current : list[0]?.device_id ?? "");
    }).catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    });
    return () => controller.abort();
  }, [user, refresh]);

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
          {telemetryConfigured && <button className="button secondary" onClick={() => setRefresh((value) => value + 1)}><RefreshCw size={17} />{c.refresh}</button>}
        </div>
        {signOutFailed && <p className="error" role="alert">{lang === "vi" ? "Không thể đăng xuất. Hãy thử lại." : "Couldn’t sign out. Try again."}</p>}
        {failed && <p className="error" role="alert">{c.requestError}</p>}
        {!telemetryConfigured ? <div className="panel empty" role="status">{c.config}</div>
          : !devices ? !failed && <div className="panel empty" role="status">{c.loading}</div>
          : !devices.length ? <div className="panel empty"><Activity size={30} /><h2>{c.noDevices}</h2><p>{c.phoneDetail}</p></div>
          : <label className="device"><span>{c.device}</span>
            <select value={device} onChange={(event) => setDevice(event.target.value)}>
              {devices.map((entry) => <option key={entry.device_id} value={entry.device_id}>{entry.name || entry.device_id}</option>)}
            </select>
          </label>}
        {device && <DeviceTelemetry key={device} user={user} device={device} refresh={refresh} />}
      </main>
    </>
  );
}
