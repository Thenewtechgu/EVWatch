import { Activity, BatteryCharging, Thermometer, Wind } from "lucide-react";
import { Header } from "../components";
import { useI18n } from "../i18n/I18nContext";
import { web } from "../i18n/web";

export function HomePage({ hasAccount }: { hasAccount: boolean }) {
  const { lang } = useI18n();
  const c = web[lang];
  const action = hasAccount ? c.open : c.signIn;
  const benefits = [
    { icon: Thermometer, title: c.thermal, detail: c.thermalDetail },
    { icon: Wind, title: c.air, detail: c.airDetail },
    { icon: BatteryCharging, title: c.electrical, detail: c.electricalDetail },
  ];
  return (
    <>
      <Header><a className="button secondary" href="#dashboard">{action}</a></Header>
      <main>
        <section className="hero frame">
          <div className="hero-copy">
            <p className="eyebrow"><Activity size={17} />{c.eyebrow}</p>
            <h1>{c.first} <span>{c.second}</span></h1>
            <p className="lede">{c.intro}</p>
            <div className="actions">
              <a className="button primary" href="#dashboard">{c.open}</a>
              <button className="button secondary" onClick={() => document.getElementById("benefits")?.scrollIntoView()}>{c.learn}</button>
            </div>
          </div>
          <figure className="sample panel" aria-label={c.sampleNote}>
            <div className="split"><span className="sample-title">{c.overview}</span><span className="tag">{c.demo}</span></div>
            <div className="sample-stats">
              <div><span>{c.battery}</span><strong>34.2 <small>°C</small></strong></div>
              <div><span>{c.voltage}</span><strong>48.6 <small>V</small></strong></div>
              <div><span>{c.current}</span><strong>2.4 <small>A</small></strong></div>
            </div>
            <div className="sample-chart">
              <p>{c.trend}</p>
              <div className="sample-grid" aria-hidden="true">
                <div className="scale"><span>40°C</span><span>35°C</span><span>30°C</span><span>25°C</span></div>
                <svg viewBox="0 0 500 152" preserveAspectRatio="none">
                  <defs><linearGradient id="fill" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop stopColor="var(--cyan)" stopOpacity=".33"/><stop offset="1" stopColor="var(--cyan)" stopOpacity="0"/></linearGradient></defs>
                  <path d="M0 112 C22 112 32 116 51 105 S80 82 103 94 S134 103 159 85 S189 85 218 73 S247 73 269 53 S298 26 320 46 S357 64 378 48 S410 43 431 56 S469 65 500 54 V152 H0Z" fill="url(#fill)"/>
                  <path d="M0 112 C22 112 32 116 51 105 S80 82 103 94 S134 103 159 85 S189 85 218 73 S247 73 269 53 S298 26 320 46 S357 64 378 48 S410 43 431 56 S469 65 500 54" stroke="var(--chart-primary)" strokeWidth="3.5" fill="none" vectorEffect="non-scaling-stroke"/>
                </svg>
              </div>
              <div className="sample-times" aria-hidden="true"><span>08:00</span><span>08:15</span><span>08:30</span><span>08:45</span></div>
            </div>
          </figure>
        </section>
        <section id="benefits" className="frame benefits">
          <h2>{c.benefits}</h2>
          <div className="benefit-grid">
            {benefits.map(({ icon: Icon, title, detail }) => <article key={title} className="panel benefit"><Icon size={23} /><h3>{title}</h3><p>{detail}</p></article>)}
          </div>
        </section>
        <section className="frame phone"><div><h2>{c.phone}</h2><p>{c.phoneDetail}</p></div><a className="button primary" href="#dashboard">{c.open}</a></section>
      </main>
      <footer className="frame site-footer">EVWatch</footer>
    </>
  );
}
