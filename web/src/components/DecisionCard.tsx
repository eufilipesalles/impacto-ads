import { useState } from "react";
import { agentLabel } from "../lib/crew";
import { decide, type Decision } from "../lib/agents";
import { money, timeAgo } from "../lib/format";

const TYPE: Record<string, string> = {
  launch_creative: "Criativo novo", pause_ad: "Pausar anúncio", activate_ad: "Ativar anúncio", set_budget: "Orçamento",
  client_message: "Mensagem ao cliente", finance_topup: "Recarga", note: "Nota",
};
const VERDICT: Record<string, { t: string; cls: string }> = {
  melhorou: { t: "Melhorou", cls: "ok" }, piorou: { t: "Piorou", cls: "crit" }, neutro: { t: "Sem mudança clara", cls: "" },
};

export function DecisionCard({ d, clientName, onDone, compact }: { d: Decision; clientName?: string; onDone: () => void; compact?: boolean }) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const a = d.action ?? { type: "note" };
  async function go(v: "approve" | "reject") {
    setBusy(v); setErr(null);
    try { await decide(d.id, v); onDone(); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(null); }
  }
  const thumb = a.thumb as string | null | undefined;
  return (
    <article className={`card dcard st-${d.status}`}>
      <div className="dcard-top">
        <span className="agent-chip">{agentLabel(d.agent)}</span>
        <span className="muted">{TYPE[a.type] ?? a.type}{(clientName ?? d.ext_client) ? ` · ${clientName ?? d.ext_client}` : ""}</span>
        {d.ext_source === "tarefas" && <span className="src-chip" title="Veio do sistema de tarefas da Impacto">Tarefas</span>}
        {d.autonomy === "baixa" && d.status === "esperando" && <span className="src-chip easy" title="Tarefa simples: pronta para aprovar">Simples</span>}
      </div>
      <div className="dcard-body">
        {thumb && <img className="dcard-thumb" src={thumb} alt="" loading="lazy" />}
        <div>
          <h3>{d.title}</h3>
          {d.rationale && <p className="dcard-why">{d.rationale}</p>}
        </div>
      </div>
      {a.type === "set_budget" && a.amount ? <p className="dcard-line">Novo orçamento: <b className="num">{money(Number(a.amount))}/dia</b></p> : null}
      {a.type === "finance_topup" && <p className="dcard-line">Valor: <b className="num">{a.amount ? money(Number(a.amount)) : "último depósito"}</b></p>}
      {a.type === "client_message" && a.text && (
        <div className="dcard-msg">
          <p>{a.text}</p>
          <button className="link-btn" onClick={() => { navigator.clipboard.writeText(String(a.text)); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? "Copiado" : "Copiar texto"}</button>
        </div>
      )}
      {a.type === "note" && a.text && <p className="dcard-line"><span className="muted">Próximo passo:</span> {String(a.text)}</p>}
      {d.due_date && d.status === "esperando" && (() => { const late = Math.floor((Date.now() - new Date(d.due_date + "T23:59:59-03:00").getTime()) / 86400000); return <p className={`dcard-line ${late > 0 ? "err-text" : "muted"}`}>{late > 0 ? `Atrasada há ${late} dia${late > 1 ? "s" : ""}` : late === 0 ? "Vence hoje" : `Vence ${new Date(d.due_date + "T12:00:00").toLocaleDateString("pt-BR")}`}</p>; })()}
      {d.ext_source === "tarefas" && <a className="link-btn" href="https://app.impactobrasiloficial.com/" target="_blank" rel="noreferrer">Abrir no sistema de tarefas</a>}
      {!compact && d.expected?.text && d.status !== "decidido" && <p className="dcard-line"><span className="muted">Esperado:</span> {d.expected.text}</p>}
      {d.status === "aguardando" && d.measure_at && <p className="dcard-line muted">Mede o resultado {new Date(d.measure_at).toLocaleDateString("pt-BR")}</p>}
      {d.result?.text && (
        <p className="dcard-result">
          {d.result.verdict && <span className={`verdict-tag ${VERDICT[d.result.verdict]?.cls ?? ""}`}>{VERDICT[d.result.verdict]?.t}</span>} {d.result.text}
        </p>
      )}
      {d.status === "recusado" && <p className="dcard-line muted">Recusado{d.decided_by ? ` por ${d.decided_by}` : ""}</p>}
      {d.status === "falhou" && <p className="err-text">Falhou: {d.error}</p>}
      {err && <p className="err-text">{err}</p>}
      {d.status === "esperando" && (
        <div className="ap-btns">
          <button className="btn primary small" disabled={!!busy} onClick={() => go("approve")}>{busy === "approve" ? "Executando…" : "Aprovar"}</button>
          <button className="btn small" disabled={!!busy} onClick={() => go("reject")}>Recusar</button>
        </div>
      )}
      <p className="dcard-foot muted">{timeAgo(d.created_at)}</p>
    </article>
  );
}
