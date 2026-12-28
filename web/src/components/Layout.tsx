import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { supabase, DEMO } from "../lib/supabase";
import { useAsync } from "../lib/hooks";
import { getAlerts, getClients } from "../lib/api";
import { agentCounts, getThreads, pendingClientIds } from "../lib/agents";
import { pagesOf, useAccess } from "../lib/role";
import { timeAgo } from "../lib/format";
import { AgentAvatar, CREW, Icon, type Agent, type AgentKey, type IconName } from "../lib/crew";
import { storeClient, storedClient } from "./ClientPicker";

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#0b0b0c" />
      <rect x="8" y="17" width="4" height="8" rx="1" fill="#fff" fillOpacity="0.55" />
      <rect x="14" y="11" width="4" height="14" rx="1" fill="#fff" />
      <rect x="20" y="6" width="4" height="19" rx="1" fill="#FF6B00" />
    </svg>
  );
}

const AGENT_KEY = "impacto.agente";
const TOOLS: { to: string; label: string; icon: IconName; end?: boolean }[] = [
  { to: "/", label: "Hoje", icon: "home", end: true },
  { to: "/clientes", label: "Clientes", icon: "users" },
  { to: "/gerenciador", label: "Gerenciador", icon: "megaphone" },
];
const MORE: { to: string; label: string; icon: IconName }[] = [
  { to: "/materiais", label: "Materiais", icon: "folder" },
  { to: "/configuracoes", label: "Configurações", icon: "settings" },
  { to: "/conta", label: "Alterar senha", icon: "key" },
];
const initials = (s: string) => s.replace(/[^\p{L}\p{N}\s]/gu, "").trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";

function useOutside(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const on = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("mousedown", on); document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", on); document.removeEventListener("keydown", key); };
  }, [open, close]);
  return ref;
}

export function Layout({ email }: { email: string }) {
  const access = useAccess();
  const role = access.role;
  const loc = useLocation();
  const nav = useNavigate();
  const [sp, setSp] = useSearchParams();

  const { data: alerts } = useAsync(() => (role === "copy" ? Promise.resolve([]) : getAlerts("open")), [role]);
  const critical = (alerts ?? []).filter((a) => a.severity === "critical").length;
  const { data: counts } = useAsync(() => (role === "copy" ? Promise.resolve({ pending: 0, money: 0 }) : agentCounts()), [role, loc.pathname]);
  const pendingSet = useAsync(() => (role === "copy" ? Promise.resolve(new Set<string>()) : pendingClientIds()), [role, loc.pathname, loc.search]);
  const badges = { pending: counts?.pending ?? 0, money: counts?.money ?? 0, alerts: critical };

  // cliente selecionado (rodapé do menu)
  const clients = useAsync(getClients, []);
  const list = useMemo(() => (clients.data ?? []).filter((c) => c.active).sort((a, b) => a.name.localeCompare(b.name)), [clients.data]);
  const routeClient = loc.pathname.startsWith("/cliente/") ? loc.pathname.split("/")[2] : "";
  const clientId = routeClient || sp.get("cliente") || storedClient();
  const client = list.find((c) => c.id === clientId) ?? null;
  useEffect(() => { if (routeClient) storeClient(routeClient); }, [routeClient]);

  // links levam junto o modo demonstração e o cliente escolhido
  const href = (full: string) => {
    const [path, qs] = full.split("?");
    const p = new URLSearchParams(qs ?? "");
    if (DEMO) p.set("demo", "");
    if (client) p.set("cliente", client.id);
    const s = p.toString().replace("demo=", "demo");
    return s ? `${path}?${s}` : path;
  };

  // agente ativo: pela rota; fora das telas de agente, o último usado
  const chatAgent = loc.pathname === "/orquestrador" ? CREW.find((a) => a.key === (sp.get("agente") ?? "theo")) : undefined;
  const byRoute = chatAgent ?? CREW.find((a) => a.routes.some((r) => loc.pathname === r || loc.pathname.startsWith(r + "/")));
  const [lastAgent, setLastAgent] = useState<AgentKey>(() => { try { return (localStorage.getItem(AGENT_KEY) as AgentKey) || "nina"; } catch { return "nina"; } });
  const agent: Agent = byRoute ?? CREW.find((a) => a.key === lastAgent) ?? CREW[1];
  useEffect(() => { if (byRoute) { setLastAgent(byRoute.key); try { localStorage.setItem(AGENT_KEY, byRoute.key); } catch { /* */ } } }, [byRoute]);
  const i = CREW.indexOf(agent);
  const ring = [CREW[(i + CREW.length - 1) % CREW.length], agent, CREW[(i + 1) % CREW.length]];
  const step = (d: number) => nav(href(CREW[(i + d + CREW.length) % CREW.length].home));
  const wheelAt = useRef(0);
  const touchX = useRef(0);

  // conversas do cliente (Theo)
  const [tick, setTick] = useState(0);
  useEffect(() => { const f = () => setTick((t) => t + 1); window.addEventListener("threads-changed", f); return () => window.removeEventListener("threads-changed", f); }, []);
  const threads = useAsync(() => (role !== "copy" ? getThreads(client?.id ?? null, agent.key) : Promise.resolve([])), [client?.id, tick, role, agent.key]);
  const thread = sp.get("conversa");

  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useOutside(moreOpen, () => setMoreOpen(false));
  const [pickOpen, setPickOpen] = useState(false);
  const [query, setQuery] = useState("");
  const pickRef = useOutside(pickOpen, () => { setPickOpen(false); setQuery(""); });

  function chooseClient(id: string) {
    storeClient(id);
    setPickOpen(false); setQuery("");
    if (routeClient) { nav(id ? `/cliente/${id}${DEMO ? "?demo" : ""}` : `/clientes${DEMO ? "?demo" : ""}`); return; }
    const next = new URLSearchParams(sp);
    if (id) next.set("cliente", id); else next.delete("cliente");
    next.delete("conversa");
    setSp(next, { replace: true });
  }

  const allowed = role === "copy" ? pagesOf(access) : null;
  const can = (to: string) => !allowed || allowed.includes(to.split(/[/?]/)[1]);
  const isOn = (full: string, end?: boolean) => {
    const [to, qs] = full.split("?");
    const want = new URLSearchParams(qs ?? "").get("agente");
    if (want && (sp.get("agente") ?? "theo") !== want) return false;
    return end ? loc.pathname === to : loc.pathname === to || loc.pathname.startsWith(to + "/");
  };
  const member = useAsync(async () => {
    if (DEMO || !email.includes("@")) return null;
    const { data } = await supabase.from("team_members").select("name").eq("email", email).maybeSingle();
    return (data?.name as string | undefined) ?? null;
  }, [email]);
  const name = member.data ?? (email.includes("@") ? email.split("@")[0].split(/[._-]/)[0] : email);
  const display = name ? name[0].toUpperCase() + name.slice(1) : "Você";
  useEffect(() => { try { if (name) localStorage.setItem("impacto.nome", display); } catch { /* */ } }, [display]); // eslint-disable-line react-hooks/exhaustive-deps
  const filtered = list.filter((c) => c.name.toLowerCase().includes(query.toLowerCase()));
  const style = { "--tint": agent.tint, "--tint-dark": agent.tintDark } as CSSProperties;

  return (
    <div className="shell" style={style}>
      <aside className="side">
        <div className="side-top">
          <Link to={href("/")} className="brand" aria-label="Impacto Ads, início"><BrandMark /><span className="brand-name">Impacto <span>Ads</span></span></Link>
          {can("/orquestrador") && <Link className="icon-btn ghost" to={href(`/orquestrador?agente=${agent.key}`)} title={`Nova conversa com ${agent.name}`} aria-label="Nova conversa"><Icon name="plus" /></Link>}
        </div>

        <div className="tools">
          {TOOLS.filter((t) => can(t.to)).map((t) => (
            <NavLink key={t.to} to={href(t.to)} end={t.end} className={() => `tool ${isOn(t.to, t.end) ? "on" : ""}`} title={t.label} aria-label={t.label}>
              <Icon name={t.icon} />
            </NavLink>
          ))}
          <div className="more" ref={moreRef}>
            <button className={`tool ${moreOpen || MORE.some((m) => isOn(m.to)) ? "on" : ""}`} title="Mais" aria-label="Mais ferramentas" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
              <Icon name="grid" />
            </button>
            {moreOpen && (
              <div className="menu" role="menu">
                {MORE.filter((m) => can(m.to)).map((m) => (
                  <Link key={m.to} role="menuitem" to={href(m.to)} onClick={() => setMoreOpen(false)}><Icon name={m.icon} /> {m.label}</Link>
                ))}
              </div>
            )}
          </div>
        </div>

        {role !== "copy" && (
          <>
            <div className="crew" role="tablist" aria-label="Agentes"
              onWheel={(e) => { if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 12) return; const now = Date.now(); if (now - wheelAt.current < 450) return; wheelAt.current = now; step(e.deltaY + e.deltaX > 0 ? 1 : -1); }}
              onTouchStart={(e) => { touchX.current = e.touches[0].clientX; }}
              onTouchEnd={(e) => { const dx = e.changedTouches[0].clientX - touchX.current; if (Math.abs(dx) > 30) step(dx < 0 ? 1 : -1); }}>
              <button className="crew-arrow" onClick={() => step(-1)} aria-label="Agente anterior" title="Agente anterior">‹</button>
              {ring.map((a, n) => (
                <button key={a.key} role="tab" aria-selected={n === 1} className={`crew-av ${n === 1 ? "on" : ""}`} title={`${a.name} · ${a.role}`}
                  onClick={() => nav(href(a.home))}>
                  <AgentAvatar agent={a.key} size={n === 1 ? (a.key === "nina" ? 150 : 76) : 36} full={n === 1 && a.key === "nina"} />
                </button>
              ))}
              <button className="crew-arrow" onClick={() => step(1)} aria-label="Próximo agente" title="Próximo agente">›</button>
            </div>
            <div className="crew-dots" aria-hidden="true">{CREW.map((a) => <i key={a.key} className={a.key === agent.key ? "on" : ""} />)}</div>
            <div className="crew-name">{agent.name}</div>
            <div className="crew-role">{agent.role}</div>
            <Link className="talk" to={href(`/orquestrador?agente=${agent.key}`)}><Icon name="chat" size={15} /> Conversar com {agent.name}</Link>
          </>
        )}

        <nav className="anav">
          {(role === "copy" ? CREW.flatMap((a) => a.nav) : agent.nav).filter((n) => can(n.to)).map((n) => (
            <NavLink key={n.to} to={href(n.to)} className={() => (isOn(n.to) ? "on" : "")}>
              <Icon name={n.icon} /><span>{n.label}</span>
              {n.badge && badges[n.badge] ? <span className="count">{badges[n.badge]}</span> : null}
            </NavLink>
          ))}
        </nav>

        {role !== "copy" && (
          <div className="convs">
            <p className="side-label">Conversas</p>
            {(threads.data ?? []).slice(0, 6).map((t) => (
              <Link key={t.id} to={href(`/orquestrador?agente=${agent.key}&conversa=${t.id}`)} className={`conv ${thread === t.id && isOn("/orquestrador") ? "on" : ""}`}>
                <span className="conv-dot" /><span className="conv-title">{t.title}</span><span className="conv-time">{timeAgo(t.updated_at)}</span>
              </Link>
            ))}
            {!(threads.data ?? []).length && <p className="side-empty">Nenhuma conversa {client ? "com este cliente" : "sobre todos os clientes"} ainda.</p>}
          </div>
        )}

        <div className="side-foot">
          <div className="picker" ref={pickRef}>
            {pickOpen && (
              <div className="picker-pop">
                <label className="picker-search"><Icon name="search" size={16} /><input autoFocus placeholder="Buscar cliente" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
                <div className="picker-list">
                  {!query && <button className={!client ? "on" : ""} onClick={() => chooseClient("")}><span className="cl-av all"><Icon name="grid" size={14} /></span>Todos os clientes</button>}
                  {filtered.map((c) => (
                    <button key={c.id} className={c.id === client?.id ? "on" : ""} onClick={() => chooseClient(c.id)}>
                      <span className="cl-av">{initials(c.name)}</span><span className="pk-name">{c.name}</span>{pendingSet.data?.has(c.id) && <span className="pk-dot" title="Tem decisão esperando no painel" aria-label="tem decisão esperando" />}
                    </button>
                  ))}
                  {!filtered.length && <p className="side-empty">Nenhum cliente com esse nome.</p>}
                </div>
              </div>
            )}
            <button className="client-card" onClick={() => setPickOpen((o) => !o)} aria-expanded={pickOpen}>
              <span className={`cl-av ${client ? "" : "all"}`}>{client ? initials(client.name) : <Icon name="grid" size={14} />}</span>
              <span className="cc-text"><b>{client?.name ?? "Todos os clientes"}</b><small>Trocar de cliente</small></span>
              <Icon name="chevronUp" size={16} />
            </button>
          </div>
          <div className="user-row">
            <span className="u-av">{display[0]}</span>
            <span className="u-name" title={email}>{display}</span>
            <Link className="icon-btn ghost" to={href("/conta")} title="Conta" aria-label="Conta"><Icon name="settings" size={16} /></Link>
            {!DEMO && <button className="icon-btn ghost" onClick={() => supabase.auth.signOut()} title="Sair" aria-label="Sair"><Icon name="logout" size={16} /></button>}
          </div>
        </div>
      </aside>
      <div className="stage">
        <div className="mobile-bar">
          <Link to={href("/")} className="brand"><BrandMark /><span className="brand-name">Impacto <span>Ads</span></span></Link>
          <nav>
            {[...TOOLS, ...CREW.flatMap((a) => a.nav)].filter((l) => can(l.to)).map((l) => (
              <NavLink key={l.to} to={href(l.to)} className={() => (isOn(l.to, "end" in l && l.end) ? "active" : "")}>{l.label}</NavLink>
            ))}
          </nav>
        </div>
        <main className="main"><Outlet /></main>
      </div>
    </div>
  );
}
