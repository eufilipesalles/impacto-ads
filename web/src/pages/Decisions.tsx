// Quadro de decisões: nada muda nas campanhas sem um "Aprovar"; depois de executar, o sistema mede e aprende
import { Link } from "react-router-dom";
import { getDecisions, type Decision } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { ClientPicker, useClientParam } from "../components/ClientPicker";
import { DecisionCard } from "../components/DecisionCard";
import { DEMO } from "../lib/supabase";

const COLS: { key: string; title: string; hint: string; match: (d: Decision) => boolean }[] = [
  { key: "esperando", title: "Esperando decisão", hint: "Aprove ou recuse", match: (d) => d.status === "esperando" || d.status === "falhou" },
  { key: "fazer", title: "Aprovado, executando", hint: "Indo para o Meta", match: (d) => d.status === "aprovado" || d.status === "executando" },
  { key: "aguardando", title: "Feito, aguardando resultado", hint: "Mede em 3 a 4 dias", match: (d) => d.status === "aguardando" },
  { key: "decidido", title: "Decidido", hint: "Resultado medido vira aprendizado", match: (d) => d.status === "decidido" || d.status === "recusado" },
];

export function DecisionsPage() {
  const c = useClientParam(true);
  const list = useAsync(() => getDecisions(c.id || null), [c.id]);
  const names = new Map(c.list.map((x) => [x.id, x.name]));
  const all = (list.data ?? []).filter((d) => d.status !== "decidido" || Date.now() - new Date(d.closed_at ?? d.created_at).getTime() < 21 * 86400_000);
  const waiting = all.filter((d) => d.status === "esperando").length;
  const q = DEMO ? "&demo" : "";
  return (
    <>
      <header className="page-head">
        <div>
          <p className="eyebrow">Filipe · Decisões{c.client ? ` · ${c.client.name}` : ""}</p>
          <h1>Decisões</h1>
          <p className="sub">{waiting ? `${waiting} esperando sua decisão.` : "Nada esperando decisão."} Cada cartão aprovado é executado, medido depois de alguns dias e vira aprendizado do cliente.</p>
        </div>
        <div className="head-actions">
          <ClientPicker value={c.id} onChange={c.set} list={c.list} allowAll />
          <Link className="btn" to={`/criativos-semana?cliente=${c.id || (c.list[0]?.id ?? "")}${q}`}>Criativos da semana</Link>
        </div>
      </header>
      {list.error && <p className="err-text">{list.error}</p>}
      <div className="board">
        {COLS.map((col) => {
          const items = all.filter(col.match);
          return (
            <section key={col.key} className="board-col">
              <div className="board-head"><h2>{col.title}</h2><span className="pill-count">{items.length}</span></div>
              <p className="help">{col.hint}</p>
              {list.loading ? <div className="loading">Carregando…</div>
                : items.length ? items.map((d) => <DecisionCard key={d.id} d={d} clientName={c.id ? undefined : (d.client_id ? names.get(d.client_id) : undefined)} onDone={list.reload} />)
                : <div className="empty small">Nada aqui</div>}
            </section>
          );
        })}
      </div>
    </>
  );
}
