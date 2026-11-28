import { useEffect, useState } from "react";
import { signOut, type User } from "firebase/auth";
import { Activity, Battery, Gauge, RefreshCw, Thermometer, Wind, Zap } from "lucide-react";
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
  { field: "voltage", label: "voltage", unit: "V", icon: Zap },
  { field: "current", label: "current", unit: "A", icon: Gauge },
  { field: "health", label: "health", unit: "%", icon: Battery },
] as const;

function useSeries(user: User, device: string, range: Range, refresh: number, includeSnapshot = false) {
  const [state, setState] = useState<{ points?: Reading[]; snapshot?: Reading | null; error: boolean }>({ error: false });

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function update() {
      try {
        const history = chart(user, device, range, controller.signal).then(
          (points) => {
            if (active) setState((previous) => ({ ...previous, points, error: false }));
          },
          () => {
            if (active) setState((previous) => ({ ...previous, error: true }));
          },
        );
        const snapshot = includeSnapshot
          ? latestSnapshot(user, device, controller.signal).then((reading) => {
            if (active) setState((previous) => ({ ...previous, snapshot: reading }));
          })
          : undefined;
        await Promise.allSettled([history, snapshot]);
      } finally {
        if (active) timer = setTimeout(update, 30_000);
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

type Metric = (typeof metrics)[number]["field"];
type HistoryControls = { range: Range; setRange: (range: Range) => void; metric: Metric; setMetric: (metric: Metric) => void };

function History({ series, range, setRange, metric, setMetric }: HistoryControls & { series: Controls }) {
  const { lang } = useI18n();
  const c = web[lang];
  const selected = metrics.find((m) => m.field === metric) ?? metrics[0];
  const date = new Intl.DateTimeFormat(lang, range === "hour" || range === "day"
    ? { hour: "2-digit", minute: "2-digit" }
    : { month: "short", day: "numeric" });
  const timeLabel = (value: number) => date.format(value * 1000);
  const hasPoints = series.points?.some((point) => point[metric] != null || (metric === "temp" && point.r_temp != null));

  return (
    <section className="panel history">
      <div className="split history-header">
        <h2>{c.history}</h2>
        <label><span className="sr-only">{c.metric}</span>
          <select value={metric} onChange={(event) => setMetric(event.target.value as typeof metric)}>
            {metrics.map((m) => <option key={m.field} value={m.field}>{c[m.label]}</option>)}
          </select>
        </label>
      </div>
      <div className="range">{ranges.map((r) => <button key={r} onClick={() => setRange(r)} aria-pressed={range === r}>{c[r]}</button>)}</div>
      {series.error && <p role="alert" className="error">{c.requestError}</p>}
      {hasPoints ? (
        <div className="chart" role="group" aria-label={c[selected.label]}>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={series.points} margin={{ top: 15, right: 14, bottom: 6, left: 0 }}>
              <CartesianGrid vertical={false} stroke="#2a3a33" />
              <XAxis dataKey="ts_epoch" type="number" domain={["dataMin", "dataMax"]} tickFormatter={timeLabel} tick={{ fill: "#afc0b9", fontSize: 13 }} minTickGap={26} />
              <YAxis width={57} tick={{ fill: "#afc0b9", fontSize: 13 }} domain={["auto", "auto"]} />
              <Tooltip labelFormatter={(value) => timeLabel(Number(value))} contentStyle={{ background: "#16241f", borderColor: "#344a40", borderRadius: 8 }} formatter={(value: number) => [new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(value) + (selected.unit ? " " + selected.unit : "")]} />
              <Legend />
              <Line type="monotone" name={c[selected.label]} dataKey={selected.field} stroke="#74eec0" strokeWidth={2.5} dot={series.points!.length < 3} isAnimationActive={false} />
              {metric === "temp" && <Line type="monotone" name={c.ambient} dataKey="r_temp" stroke="#83aaff" strokeWidth={2} dot={series.points!.length < 3} isAnimationActive={false} />}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : !series.error && <p className="empty" role="status">{series.points ? c.noReadings : c.loading}</p>}
    </section>
  );
}

function DeviceTelemetry({ user, device, refresh }: { user: User; device: string; refresh: number }) {
  const { lang } = useI18n();
  const c = web[lang];
  const [range, setRange] = useState<Range>("hour");
  const [metric, setMetric] = useState<Metric>("temp");
  const historyControls = { range, setRange, metric, setMetric };
  const recent = useSeries(user, device, "hour", refresh, true);
  const latestChartPoint = recent.points?.at(-1);
  const latest = recent.snapshot && (!latestChartPoint || recent.snapshot.ts_epoch > latestChartPoint.ts_epoch)
    ? recent.snapshot
    : latestChartPoint;
  const status = latest?.status;
  const statusLabel = status === 1 ? c.normal : status === 2 ? c.warning : status === 3 ? c.danger : c.unknown;
  const number = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 });
  const date = new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" });

  return (
    <>
      <div className="split reading-meta">
        <p role="status">{latest ? c.updated + " · " + date.format(latest.ts_epoch * 1000) : recent.error ? c.requestError : recent.points ? c.noRecent : c.loading}</p>
        <span className="tag" data-status={status}>{statusLabel}</span>
      </div>
      {recent.error && latest && range !== "hour" && <p className="error" role="alert">{c.requestError}</p>}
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
