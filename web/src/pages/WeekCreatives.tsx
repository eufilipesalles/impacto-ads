// Criativos da semana: a equipe envia, a IA lê cada peça e abre decisões no quadro
import { useState } from "react";
import { Link } from "react-router-dom";
import { getWeekCreatives, mondayOf, reviewWeek, setCreativeWeek, shiftWeek, type WeekCreative } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { ClientPicker, useClientParam } from "../components/ClientPicker";
import { CreativeIntake } from "../components/AddCreative";
import { DEMO } from "../lib/supabase";

const REC: Record<string, { t: string; cls: string }> = { lancar: { t: "Lançar", cls: "ok" }, segurar: { t: "Segurar", cls: "warn" }, descartar: { t: "Descartar", cls: "crit" } };
const fmtWeek = (iso: string) => { const d = new Date(iso + "T12:00:00Z"); const e = new Date(d); e.setUTCDate(e.getUTCDate() + 6);
  const f = (x: Date) => x.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" }); return `${f(d)} a ${f(e)}`; };

function Item({ a, onChange }: { a: WeekCreative; onChange: () => void }) {
  const [notes, setNotes] = useState(a.notes ?? "");
  const r = a.ai_review;
  return (
    <article className="card wc-item">
      {a.thumbnail_url ? <img className="wc-thumb" src={a.thumbnail_url} alt={a.name} loading="lazy" /> : <div className="wc-thumb ph">{a.kind === "video" ? "Vídeo" : "Imagem"}</div>}
      <div className="wc-body">
        <div className="wc-name"><b>{a.name}</b>{a.used_at ? <span className="status-tag ACTIVE">No ar</span> : <span className="status-tag">Fora do ar</span>}</div>
        {r ? (
          <div className="wc-review">
            <div>{r.recomendacao && <span className={`verdict-tag ${REC[r.recomendacao]?.cls}`}>{REC[r.recomendacao]?.t}</span>} {r.nota ? <span className="num">nota {r.nota}/10</span> : null}</div>
            {r.pontos_fortes && <p><span className="muted">Forte:</span> {r.pontos_fortes}</p>}
            {r.riscos && <p><span className="muted">Risco:</span> {r.riscos}</p>}
          </div>
        ) : a.reviewed_at ? <p className="help">Analisado pelas regras (sem leitura da IA).</p> : <p className="help">Ainda não analisado.</p>}
        <textarea className="input" rows={2} placeholder="Nota para o Gestor (oferta, público, onde usar…)" value={notes}
          onChange={(e) => setNotes(e.target.value)} onBlur={() => notes !== (a.notes ?? "") && setCreativeWeek(a.id, a.week_of, notes)} />
        <button className="link-btn" onClick={async () => { await setCreativeWeek(a.id, null); onChange(); }}>Tirar da semana</button>
      </div>
    </article>
  );
}

export function WeekCreativesPage() {
  const c = useClientParam(true);
  const [week, setWeek] = useState(mondayOf());
  const items = useAsync(() => (c.id ? getWeekCreatives(c.id, week) : Promise.resolve([])), [c.id, week]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const q = DEMO ? "&demo" : "";

  async function run() {
    setBusy(true); setMsg(null);
    try {
      const r = await reviewWeek(c.id, week);
      setMsg(r.note ?? `${r.reviewed} criativo(s) analisado(s)${r.by_ai ? " pela IA" : " pelas regras (IA desligada)"}; ${r.created} decisão(ões) no quadro.`);
      items.reload();
    } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  }

  if (!c.id) return (
    <>
      <header className="page-head"><div><p className="eyebrow">Filipe · Criativos da semana · Todos os clientes</p><h1>Criativos da semana</h1>
        <p className="sub">Os criativos são enviados por cliente. Escolha o cliente no seletor do canto inferior esquerdo para enviar ou analisar as peças da semana.</p></div></header>
      <div className="card empty-card"><p className="muted">Nenhum cliente escolhido.</p></div>
    </>
  );
  return (
    <>
      <header className="page-head">
        <div>
          <p className="eyebrow">Filipe · Criativos da semana{c.client ? ` · ${c.client.name}` : ""}</p>
          <h1>Criativos da semana</h1>
          <p className="sub">Envie aqui os criativos da semana de cada cliente. O Gestor IA lê cada peça, cruza com o que já está performando e abre as decisões no quadro.</p>
        </div>
        <div className="head-actions">
          <ClientPicker value={c.id} onChange={c.set} list={c.list} />
          <div className="seg" role="group" aria-label="Semana">
            <button onClick={() => setWeek(shiftWeek(week, -1))} aria-label="Semana anterior">←</button>
            <button className="on" disabled>{fmtWeek(week)}</button>
            <button onClick={() => setWeek(shiftWeek(week, 1))} aria-label="Próxima semana">→</button>
          </div>
        </div>
      </header>

      {c.id && (
        <section className="card wc-intake">
          <CreativeIntake clientId={c.id} onAsset={async (a) => { await setCreativeWeek(a.id, week); items.reload(); }} />
        </section>
      )}

      <div className="section-head" style={{ marginTop: 22 }}>
        <h2>{(items.data ?? []).length} criativo(s) na semana</h2>
        <div className="head-actions">
          {msg && <span className="help">{msg} {msg.includes("quadro") && <Link to={`/decisoes?cliente=${c.id}${q}`}>Abrir o quadro →</Link>}</span>}
          <button className="btn primary" disabled={busy || !(items.data ?? []).length} onClick={run}>{busy ? "Analisando…" : "Analisar e gerar decisões"}</button>
        </div>
      </div>
      {items.error && <p className="err-text">{items.error}</p>}
      {items.loading ? <div className="loading">Carregando…</div>
        : (items.data ?? []).length ? <div className="wc-grid">{(items.data ?? []).map((a) => <Item key={a.id} a={a} onChange={items.reload} />)}</div>
        : <div className="card empty">Nenhum criativo nesta semana. Envie acima.</div>}
    </>
  );
}
