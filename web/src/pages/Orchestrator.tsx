// Orquestrador por cliente: um pedido vira um pacote com o trabalho de cada agente, para aprovar de uma vez
import { useEffect, useRef, useState } from "react";
import { decideBundle, getMessages, getThreads, orchestrate, type Bundle } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { ClientPicker, useClientParam } from "../components/ClientPicker";
import { DecisionCard } from "../components/DecisionCard";

const IDEAS = ["Prepara o plano da semana", "Monta a campanha de janeiro", "Por que o custo subiu?", "O que fazer com os criativos novos?"];

function BundleCard({ b, onDone }: { b: Bundle; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const pending = b.items.filter((i) => i.status === "esperando").length;
  async function all(v: "approve" | "reject") {
    setBusy(true); setErr(null);
    try { await decideBundle(b.id, v); } catch (e) { setErr(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); onDone(); }
  }
  return (
    <div className="bundle">
      <div className="bundle-head">
        <div><b>{b.title}</b>{b.summary && <p className="help">{b.summary}</p>}</div>
        {pending > 0 ? (
          <div className="ap-btns">
            <button className="btn primary small" disabled={busy} onClick={() => all("approve")}>{busy ? "Executando…" : `Aprovar tudo (${pending})`}</button>
            <button className="btn small" disabled={busy} onClick={() => all("reject")}>Recusar tudo</button>
          </div>
        ) : <span className={`verdict-tag ${b.status === "recusado" ? "" : "ok"}`}>{b.status === "recusado" ? "Recusado" : "Aprovado"}</span>}
      </div>
      {err && <p className="err-text">{err}</p>}
      <div className="bundle-items">{b.items.map((d) => <DecisionCard key={d.id} d={d} compact onDone={onDone} />)}</div>
    </div>
  );
}

export function OrchestratorPage() {
  const c = useClientParam();
  const threads = useAsync(() => (c.id ? getThreads(c.id) : Promise.resolve([])), [c.id]);
  const [thread, setThread] = useState<string | null>(null);
  useEffect(() => { setThread(null); }, [c.id]);
  const conv = useAsync(() => (thread ? getMessages(thread) : Promise.resolve({ messages: [], bundles: [] })), [thread]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [conv.data, busy]);

  async function send(msg = text) {
    if (!msg.trim() || !c.id) return;
    setBusy(true); setErr(null); setText("");
    try { const r = await orchestrate(c.id, msg.trim(), thread); setThread(r.thread_id); threads.reload(); conv.reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setText(msg); } finally { setBusy(false); }
  }
  const bundles = new Map((conv.data?.bundles ?? []).map((b) => [b.id, b]));
  const pendingMsg = busy ? text : null;

  return (
    <>
      <header className="page-head">
        <div>
          <p className="eyebrow"><span className="eyebrow-dot" />Agentes · Orquestrador</p>
          <h1>Orquestrador{c.client ? ` em ${c.client.name}` : ""}</h1>
          <p className="sub">Peça em uma frase. O orquestrador divide o trabalho entre Gestor IA, Criativos, Atendimento e Financeiro e devolve um pacote para você aprovar.</p>
        </div>
        <div className="head-actions"><ClientPicker value={c.id} onChange={c.set} list={c.list} /></div>
      </header>
      <div className="orq">
        <aside className="card orq-side">
          <button className="btn small primary" onClick={() => setThread(null)}>Nova conversa</button>
          <p className="help" style={{ marginTop: 14 }}>Conversas</p>
          {(threads.data ?? []).map((t) => (
            <button key={t.id} className={`orq-thread ${t.id === thread ? "on" : ""}`} onClick={() => setThread(t.id)}>
              <span>{t.title}</span><span className="muted">{timeAgo(t.updated_at)}</span>
            </button>
          ))}
          {!(threads.data ?? []).length && <p className="help">Nenhuma ainda.</p>}
        </aside>
        <section className="card orq-main">
          <div className="orq-log">
            {!thread && !busy && (
              <div className="orq-hello">
                <h2>Por onde começamos?</h2>
                <div className="chips">{IDEAS.map((i) => <button key={i} className="chip" onClick={() => send(i)}>{i}</button>)}</div>
              </div>
            )}
            {(conv.data?.messages ?? []).map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.role === "agent" && <p className="msg-who">{m.agent ?? "Orquestrador"} · {timeAgo(m.created_at)}</p>}
                <p className="msg-text">{m.content}</p>
                {m.steps?.length ? (
                  <ul className="orq-steps">{m.steps.map((s, i) => <li key={i}><span className="agent-chip">{s.agent}</span> {s.did}</li>)}</ul>
                ) : null}
                {m.bundle_id && bundles.get(m.bundle_id) && <BundleCard b={bundles.get(m.bundle_id)!} onDone={conv.reload} />}
              </div>
            ))}
            {pendingMsg !== null && busy && <div className="msg agent"><p className="msg-who">Orquestrador</p><p className="msg-text muted">Distribuindo para os agentes…</p></div>}
            <div ref={endRef} />
          </div>
          {err && <p className="err-text" style={{ padding: "0 16px" }}>{err}</p>}
          <div className="orq-input">
            <textarea className="input" rows={2} placeholder={`Peça algo ao orquestrador${c.client ? ` sobre ${c.client.name}` : ""}…`} value={text}
              onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} disabled={busy} />
            <button className="btn primary" onClick={() => send()} disabled={busy || !text.trim()}>{busy ? "Trabalhando…" : "Enviar"}</button>
          </div>
        </section>
      </div>
    </>
  );
}
