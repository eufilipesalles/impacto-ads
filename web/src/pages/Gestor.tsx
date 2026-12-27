// Gestor IA: o que mudou na semana, por quê, e o que fazer
import { useState } from "react";
import { Link } from "react-router-dom";
import { aiStatus, explainNow, getExplanation, suggestionToBoard } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { count, money, timeAgo } from "../lib/format";
import { ClientPicker, useClientParam } from "../components/ClientPicker";
import { DEMO } from "../lib/supabase";
import { AgentAvatar } from "../lib/crew";

const dm = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
function Delta({ now, prev, lowerIsBetter }: { now: number | null; prev: number | null; lowerIsBetter?: boolean }) {
  if (now === null || prev === null || !prev) return <span className="muted">sem comparação</span>;
  const d = (now / prev - 1) * 100;
  const good = lowerIsBetter ? d < 0 : d > 0;
  if (Math.abs(d) < 1) return <span className="muted">estável</span>;
  return <span className={`delta ${good ? "good" : "bad"}`}>{d > 0 ? "▲" : "▼"} {Math.abs(Math.round(d))}%</span>;
}

export function GestorPage() {
  const c = useClientParam();
  const exp = useAsync(() => (c.id ? getExplanation(c.id) : Promise.resolve(null)), [c.id]);
  const ai = useAsync(aiStatus, []);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const e = exp.data;
  const q = DEMO ? "&demo" : "";

  async function refresh() {
    setBusy(true); setErr(null); setSent(false);
    try { await explainNow(c.id); exp.reload(); } catch (x) { setErr(x instanceof Error ? x.message : String(x)); } finally { setBusy(false); }
  }
  const t = e?.data.totals;
  const L = e?.data.label;

  return (
    <>
      <header className="page-head">
        <div>
          <p className="eyebrow">Aline · Gestora de tráfego{c.client ? ` · ${c.client.name}` : ""}</p>
          <h1>Métricas</h1>
          <p className="sub">Os números da semana contra a semana anterior, com o motivo da mudança e a próxima ação.{ai.data && !ai.data.ai ? " IA desligada: a explicação usa as regras do sistema." : ""}</p>
        </div>
        <div className="head-actions">
          <ClientPicker value={c.id} onChange={c.set} list={c.list} />
          <button className="btn primary" onClick={refresh} disabled={busy || !c.id}>{busy ? "Analisando…" : "Atualizar análise"}</button>
        </div>
      </header>
      {err && <p className="err-text">{err}</p>}
      {exp.loading ? <div className="loading">Carregando…</div> : !e ? (
        <div className="card empty">Ainda sem análise para este cliente. Clique em "Atualizar análise".</div>
      ) : (
        <>
          <section className="card">
            <div className="kpis">
              <div className="stat gx-main"><div className="stat-label">{L!.cost[0].toUpperCase() + L!.cost.slice(1)}</div>
                <div className="stat-value">{money(t!.cost_now)}</div>
                <div className="stat-note">semana passada {money(t!.cost_prev)} · <Delta now={t!.cost_now} prev={t!.cost_prev} lowerIsBetter /></div></div>
              <div className="stat"><div className="stat-label">{L!.many[0].toUpperCase() + L!.many.slice(1)}</div><div className="stat-value">{count(t!.now.res)}</div>
                <div className="stat-note">antes {count(t!.prev.res)} · <Delta now={t!.now.res} prev={t!.prev.res} /></div></div>
              <div className="stat"><div className="stat-label">Investido</div><div className="stat-value">{money(t!.now.spend)}</div>
                <div className="stat-note">antes {money(t!.prev.spend)}</div></div>
              <div className="stat"><div className="stat-label">Meta de custo</div><div className="stat-value">{money(e.data.target)}</div>
                <div className="stat-note">{e.data.target ? (t!.cost_now && t!.cost_now <= e.data.target ? "dentro da meta" : "acima da meta") : "defina no Piloto"}</div></div>
              <div className="stat"><div className="stat-label">Período</div><div className="stat-value small">{dm(e.since)} a {dm(e.until)}</div>
                <div className="stat-note">contra {dm(e.data.prev_since)} a {dm(e.data.prev_until)}</div></div>
            </div>
          </section>

          <section className="card gx-why">
            <div className="gx-avatar" aria-hidden="true"><AgentAvatar agent="nina" size={40} /></div>
            <div>
              <p className="eyebrow">Por que {e.by_ai ? "· leitura da IA" : "· regras do sistema"} · {timeAgo(e.created_at)}</p>
              <h2>{e.headline}</h2>
              <p>{e.text}</p>
            </div>
            {e.suggestion && (
              <div className="gx-sug">
                <p className="muted">Sugestão</p>
                <b>{e.suggestion.title}</b>
                {e.suggestion.rationale && <p className="help">{e.suggestion.rationale}</p>}
                {sent ? <Link className="btn small" to={`/decisoes?cliente=${c.id}${q}`}>Ver no quadro →</Link>
                  : <button className="btn primary small" onClick={async () => { await suggestionToBoard(e.id); setSent(true); }}>Mandar para o quadro</button>}
              </div>
            )}
          </section>

          <section className="card" style={{ marginTop: 18 }}>
            <div className="section-head" style={{ padding: "16px 18px 0" }}><h2>Anúncios</h2><span className="hint">semana atual × anterior</span></div>
            <div className="table-wrap">
              <table className="gx-table">
                <thead><tr><th>Anúncio</th><th>Investido</th><th>{L!.many}</th><th>{L!.cost}</th><th>Antes</th><th>Tendência</th></tr></thead>
                <tbody>
                  {e.data.ads.map((a) => (
                    <tr key={a.id}>
                      <td><div className="gx-ad">{a.thumb ? <img src={a.thumb} alt="" /> : <span className="gx-ph" />}<span>{a.name}</span>{a.status !== "ACTIVE" && <span className="status-tag">{a.status === "PAUSED" ? "pausado" : "parado"}</span>}</div></td>
                      <td className="num">{money(a.spend)}</td>
                      <td className="num">{count(a.results)}</td>
                      <td className="num">{money(a.cost)}</td>
                      <td className="num muted">{money(a.prev_cost)}</td>
                      <td><Delta now={a.cost} prev={a.prev_cost} lowerIsBetter /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
