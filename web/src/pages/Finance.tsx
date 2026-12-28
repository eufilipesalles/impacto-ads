// Agente financeiro: saldo de cada conta, quantos dias dura, pedidos de recarga e os Pix gerados
import { useState } from "react";
import { Link } from "react-router-dom";
import { billingLink, cancelTopup, getFinance, requestTopup, runFinance, type FinanceAccount, type PaymentRequest } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { money, timeAgo } from "../lib/format";
import { DEMO } from "../lib/supabase";
import { useClientParam } from "../components/ClientPicker";

export const FIN_STATUS: Record<string, { t: string; cls: string }> = {
  sem_saldo: { t: "Sem saldo", cls: "crit" }, recarregar: { t: "Recarregar", cls: "crit" }, atencao: { t: "Atenção", cls: "warn" },
  ok: { t: "Ok", cls: "ok" }, parado: { t: "Parado", cls: "" }, pos_pago: { t: "Cartão", cls: "" },
};
export const REQ_STATUS: Record<string, { t: string; cls: string }> = {
  aguardando_pix: { t: "Pix a gerar", cls: "warn" }, pix_gerado: { t: "Pix gerado, aguardando pagamento", cls: "warn" }, pago: { t: "Pago", cls: "ok" },
  expirado: { t: "Pix expirou", cls: "crit" }, cancelado: { t: "Cancelado", cls: "" }, erro: { t: "Erro ao gerar", cls: "crit" },
};
const ORDER = ["sem_saldo", "recarregar", "atencao", "ok", "parado", "pos_pago"];

export function PixBox({ r, onChange }: { r: PaymentRequest; onChange?: () => void }) {
  const [copied, setCopied] = useState(false);
  const s = REQ_STATUS[r.status];
  return (
    <div className="pix">
      <div className="pix-top">
        <b className="num">{money(r.amount)}</b>
        <span className={`verdict-tag ${s?.cls}`}>{s?.t ?? r.status}</span>
      </div>
      {r.pix_code ? (
        <div className="pix-code">
          <code>{r.pix_code.slice(0, 38)}…</code>
          <button className="btn small" onClick={() => { navigator.clipboard.writeText(r.pix_code!); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copiado" : "Copiar Pix"}</button>
        </div>
      ) : r.status === "aguardando_pix" ? <p className="help">O Pix é gerado no Gerenciador pela rotina diária no seu navegador.</p> : null}
      {r.pix_expires_at && r.status === "pix_gerado" && <p className="help">Vence {new Date(r.pix_expires_at).toLocaleDateString("pt-BR")}</p>}
      {r.paid_at && <p className="help">Pago {timeAgo(r.paid_at)}</p>}
      {r.error && <p className="err-text">{r.error}</p>}
      {onChange && ["aguardando_pix", "pix_gerado", "erro"].includes(r.status) && (
        <button className="link-btn" onClick={async () => { await cancelTopup(r.id); onChange(); }}>Cancelar pedido</button>
      )}
    </div>
  );
}

function Row({ a, req, onChange }: { a: FinanceAccount; req?: PaymentRequest; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const st = FIN_STATUS[a.finance_status ?? ""] ?? { t: "—", cls: "" };
  const q = DEMO ? "?demo" : "";
  return (
    <tr>
      <td><Link to={`/cliente/${a.client_id}${q}`}><b>{a.client_name}</b></Link><div className="muted small">{a.id.replace("act_", "")}</div></td>
      <td><span className={`verdict-tag ${st.cls}`}>{st.t}</span></td>
      <td className="num">{a.prepaid_balance === null ? <span className="muted">{a.funding_display ?? "—"}</span> : money(a.prepaid_balance)}</td>
      <td className="num">{a.avg_daily_spend ? money(a.avg_daily_spend) : "—"}</td>
      <td className="num">{a.days_left === null ? "—" : `${String(a.days_left).replace(".", ",")} d`}</td>
      <td className="num">{a.last_topup_amount ? <>{money(a.last_topup_amount)}{a.last_topup_at && <span className="help" style={{ display: "block", marginTop: 0 }}>{new Date(a.last_topup_at).toLocaleDateString("pt-BR")}{a.last_deposit_method ? ` · ${a.last_deposit_method}` : ""}</span>}</> : <span className="muted">—</span>}</td>
      <td><div className="fin-req">
        {req ? <PixBox r={req} onChange={onChange} />
          : a.prepaid_balance !== null ? (
            <button className="btn small" disabled={busy} onClick={async () => { setBusy(true); setErr(null); try { await requestTopup(a.id); onChange(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); } }}>
              {busy ? "Pedindo…" : "Pedir recarga"}
            </button>) : <span className="muted">—</span>}
        {err && <p className="err-text">{err}</p>}
        {a.prepaid_balance !== null && <a className="link-btn" href={billingLink(a.id)} target="_blank" rel="noreferrer">Abrir cobrança no Meta</a>}
      </div></td>
    </tr>
  );
}

export function FinancePage() {
  const fin = useAsync(getFinance, []);
  const c = useClientParam(true);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"atencao" | "todas">("atencao");
  const accs = [...(fin.data?.accounts ?? []).filter((a) => !c.id || a.client_id === c.id)].sort((a, b) => ORDER.indexOf(a.finance_status ?? "") - ORDER.indexOf(b.finance_status ?? "") || (a.days_left ?? 99) - (b.days_left ?? 99));
  const reqs = (fin.data?.requests ?? []).filter((r) => !c.id || r.client_id === c.id);
  const open = new Map<string, PaymentRequest>();
  for (const r of reqs) if (!open.has(r.ad_account_id) && ["aguardando_pix", "pix_gerado", "erro", "expirado"].includes(r.status)) open.set(r.ad_account_id, r);
  const shown = filter === "todas" ? accs : accs.filter((a) => ["sem_saldo", "recarregar", "atencao"].includes(a.finance_status ?? "") || open.has(a.id));
  const n = (s: string) => accs.filter((a) => a.finance_status === s).length;
  const paid7 = reqs.filter((r) => r.status === "pago" && r.paid_at && Date.now() - new Date(r.paid_at).getTime() < 7 * 86400_000);
  const checked = accs.map((a) => a.finance_checked_at).filter(Boolean).sort().pop() ?? null;

  return (
    <>
      <header className="page-head">
        <div>
          <p className="eyebrow">Caio · Financeiro{c.client ? ` · ${c.client.name}` : ""}</p>
          <h1>Saldos e recargas</h1>
          <p className="sub">Todo dia às 7h o agente confere o saldo de cada conta, calcula quantos dias ele dura e abre o pedido de recarga com o valor do último depósito pago. O Pix entra aqui assim que é gerado, e o pagamento é marcado sozinho quando o saldo sobe. Última conferência {timeAgo(checked)}.</p>
        </div>
        <div className="head-actions">
          <div className="seg"><button className={filter === "atencao" ? "on" : ""} onClick={() => setFilter("atencao")}>Precisam de atenção</button><button className={filter === "todas" ? "on" : ""} onClick={() => setFilter("todas")}>Todas</button></div>
          <button className="btn" disabled={busy} onClick={async () => { setBusy(true); try { await runFinance(); fin.reload(); } finally { setBusy(false); } }}>{busy ? "Conferindo…" : "Conferir agora"}</button>
        </div>
      </header>
      <section className="card">
        <div className="kpis">
          <div className="stat"><div className="stat-label">Sem saldo</div><div className="stat-value">{n("sem_saldo")}</div><div className="stat-note">com campanha ativa</div></div>
          <div className="stat"><div className="stat-label">Acabando (até 3 dias)</div><div className="stat-value">{n("recarregar")}</div></div>
          <div className="stat"><div className="stat-label">Atenção (até 6 dias)</div><div className="stat-value">{n("atencao")}</div></div>
          <div className="stat"><div className="stat-label">Pix aguardando pagamento</div><div className="stat-value">{reqs.filter((r) => r.status === "pix_gerado").length}</div>
            <div className="stat-note">{reqs.filter((r) => r.status === "aguardando_pix").length} a gerar</div></div>
          <div className="stat"><div className="stat-label">Pagos em 7 dias</div><div className="stat-value">{paid7.length}</div><div className="stat-note">{money(paid7.reduce((t, r) => t + Number(r.amount), 0))}</div></div>
        </div>
      </section>
      {fin.error && <p className="err-text">{fin.error}</p>}
      <section className="card" style={{ marginTop: 18 }}>
        <div className="table-wrap">
          <table className="fin-table">
            <thead><tr><th>Cliente</th><th>Situação</th><th>Saldo</th><th>Gasto/dia</th><th>Dura</th><th>Último depósito</th><th>Recarga</th></tr></thead>
            <tbody>
              {fin.loading ? <tr><td colSpan={7} className="loading">Carregando…</td></tr>
                : shown.length ? shown.map((a) => <Row key={a.id} a={a} req={open.get(a.id)} onChange={fin.reload} />)
                : <tr><td colSpan={7} className="empty">Nenhuma conta precisando de recarga agora.</td></tr>}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
