// Orquestrador por cliente: um pedido vira um pacote com o trabalho de cada agente, para aprovar de uma vez
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { AgentAvatar, agentLabel, agentOf } from "../lib/crew";
import { decideBundle, getMessages, orchestrate, type Bundle } from "../lib/agents";
import { useAsync } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { useClientParam } from "../components/ClientPicker";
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
  const [sp, setSp] = useSearchParams();
  const thread = sp.get("conversa");
  const setThread = (id: string | null) => { const n = new URLSearchParams(sp); if (id) n.set("conversa", id); else n.delete("conversa"); setSp(n, { replace: true }); };
  const conv = useAsync(() => (thread ? getMessages(thread) : Promise.resolve({ messages: [], bundles: [] })), [thread]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pendingMsg, setPending] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [conv.data, busy]);

  async function send(msg = text) {
    if (!msg.trim() || !c.id) return;
    setBusy(true); setErr(null); setText(""); setPending(msg.trim());
    try { const r = await orchestrate(c.id, msg.trim(), thread); setThread(r.thread_id); window.dispatchEvent(new Event("threads-changed")); conv.reload(); }
    catch (e) { setErr(e instanceof Error ? e.message : String(e)); setText(msg); } finally { setBusy(false); setPending(null); }
  }
  const bundles = new Map((conv.data?.bundles ?? []).map((b) => [b.id, b]));

  const first = (() => { try { const e = localStorage.getItem("impacto.nome"); return e || ""; } catch { return ""; } })();
  const empty = !thread && !busy && !pendingMsg;
  const input = (
    <div className="ask">
      <textarea rows={2} placeholder={`Peça algo ao Theo${c.client ? ` sobre ${c.client.name}` : ""}`} value={text}
        onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } }} disabled={busy} />
      <div className="ask-bar">
        <span className="ask-agent"><AgentAvatar agent="theo" size={18} /> Theo</span>
        <button className="send" onClick={() => send()} disabled={busy || !text.trim()} aria-label="Enviar">↑</button>
      </div>
    </div>
  );

  return (
    <div className="chat">
      <header className="chat-head">
        <h1 className="chat-title">Theo{c.client ? ` em ${c.client.name}` : ""}</h1>
        {thread && <button className="btn small" onClick={() => setThread(null)}>Nova conversa</button>}
      </header>
      {empty ? (
        <div className="chat-hello">
          <AgentAvatar agent="theo" size={96} />
          <h2>Por onde começamos{first ? `, ${first}` : ""}?</h2>
          <p className="muted">O Theo divide o pedido entre o Filipe (tráfego e criativos) e o Caio (financeiro) e devolve um pacote para você aprovar.</p>
          {input}
          <div className="chips">{IDEAS.map((i) => <button key={i} className="chip" onClick={() => send(i)}>{i}</button>)}</div>
        </div>
      ) : (
        <>
          <div className="chat-log">
            {(conv.data?.messages ?? []).map((m) => (
              <div key={m.id} className={`msg ${m.role}`}>
                {m.role === "agent" && <p className="msg-who"><AgentAvatar agent={agentOf(m.agent)?.key ?? "theo"} size={20} /> <b>{agentLabel(m.agent)}</b> <span className="muted">{timeAgo(m.created_at)}</span></p>}
                <p className="msg-text">{m.content}</p>
                {m.steps?.length ? (
                  <ul className="orq-steps">{m.steps.map((s, i) => <li key={i}><span className="agent-chip">{agentLabel(s.agent)}</span> {s.did}</li>)}</ul>
                ) : null}
                {m.bundle_id && bundles.get(m.bundle_id) && <BundleCard b={bundles.get(m.bundle_id)!} onDone={conv.reload} />}
              </div>
            ))}
            {pendingMsg !== null && busy && <div className="msg user"><p className="msg-text">{pendingMsg}</p></div>}
            {busy && <div className="msg agent"><p className="msg-who"><AgentAvatar agent="theo" size={20} /> <b>Theo</b></p><p className="msg-text muted">Distribuindo para o Filipe e o Caio…</p></div>}
            <div ref={endRef} />
          </div>
          {err && <p className="err-text">{err}</p>}
          <div className="chat-foot">{input}</div>
        </>
      )}
      {empty && err && <p className="err-text">{err}</p>}
    </div>
  );
}
