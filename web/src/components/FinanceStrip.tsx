// Painel do cliente: situação do saldo e o Pix de recarga em aberto
import { Link } from "react-router-dom";
import { getClientFinance } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { money, timeAgo } from "../lib/format";
import { FIN_STATUS, PixBox } from "../pages/Finance";
import { DEMO } from "../lib/supabase";

export function FinanceStrip({ clientId }: { clientId: string }) {
  const fin = useAsync(() => getClientFinance(clientId), [clientId]);
  const accs = fin.data?.accounts ?? [];
  if (!accs.length) return null;
  const open = (fin.data?.requests ?? []).find((r) => ["aguardando_pix", "pix_gerado", "erro", "expirado"].includes(r.status));
  const lastPaid = (fin.data?.requests ?? []).find((r) => r.status === "pago");
  return (
    <section className="card fin-strip">
      {accs.map((a) => {
        const st = FIN_STATUS[a.finance_status ?? ""] ?? { t: "—", cls: "" };
        return (
          <div key={a.id} className="fin-strip-acc">
            <p className="eyebrow">Agente financeiro · conferido {timeAgo(a.finance_checked_at)}</p>
            <div className="fin-strip-line">
              <span className={`verdict-tag ${st.cls}`}>{st.t}</span>
              <b className="num">{a.prepaid_balance === null ? a.funding_display ?? "—" : money(a.prepaid_balance)}</b>
              {a.days_left !== null && <span className="muted">dura ~{String(a.days_left).replace(".", ",")} dias no ritmo de {money(a.avg_daily_spend)}/dia</span>}
              {a.last_topup_amount && <span className="muted">· último depósito {money(a.last_topup_amount)}{a.last_topup_at ? ` em ${new Date(a.last_topup_at).toLocaleDateString("pt-BR")}` : ""}</span>}
            </div>
          </div>
        );
      })}
      <div className="fin-strip-pix">
        {open ? <PixBox r={open} onChange={fin.reload} /> : lastPaid ? <p className="help">Último depósito pago {timeAgo(lastPaid.paid_at)} ({money(lastPaid.amount)}).</p> : <p className="help">Nenhum pedido de recarga aberto.</p>}
        <Link className="link-btn" to={`/financeiro${DEMO ? "?demo" : ""}`}>Ver todas as contas →</Link>
      </div>
    </section>
  );
}
