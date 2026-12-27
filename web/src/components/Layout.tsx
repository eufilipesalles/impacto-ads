import { NavLink, Outlet } from "react-router-dom";
import { supabase, DEMO } from "../lib/supabase";
import { useAsync } from "../lib/hooks";
import { getAlerts } from "../lib/api";
import { agentCounts } from "../lib/agents";
import { pagesOf, useAccess } from "../lib/role";

export function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="7" fill="#ffffff" fillOpacity="0.08" />
      <rect x="7" y="17" width="4" height="8" rx="1" fill="#fff" fillOpacity="0.55" />
      <rect x="14" y="11" width="4" height="14" rx="1" fill="#fff" />
      <rect x="21" y="6" width="4" height="19" rx="1" fill="#FF6B00" />
    </svg>
  );
}

export function Layout({ email }: { email: string }) {
  const access = useAccess();
  const role = access.role;
  const { data: alerts } = useAsync(() => (role === "copy" ? Promise.resolve([]) : getAlerts("open")), [role]);
  const critical = (alerts ?? []).filter((a) => a.severity === "critical").length;
  const { data: counts } = useAsync(() => (role === "copy" ? Promise.resolve({ pending: 0, money: 0 }) : agentCounts()), [role]);
  const pending = counts?.pending ?? 0, money = counts?.money ?? 0;
  const q = DEMO ? window.location.search.replace(/[&?](cliente|aba|dias)=[^&]*/g, "") : "";
  const all = [
    { to: `/${q}`, label: "Hoje", end: true },
    { to: `/clientes${q}`, label: "Clientes" },
    { to: `/orquestrador${q}`, label: "Orquestrador", group: "Agentes" },
    { to: `/decisoes${q}`, label: "Decisões", badge: pending },
    { to: `/criativos-semana${q}`, label: "Criativos da semana" },
    { to: `/gestor${q}`, label: "Gestor IA" },
    { to: `/financeiro${q}`, label: "Financeiro", badge: money, endGroup: true },
    { to: `/gerenciador${q}`, label: "Gerenciador" },
    { to: `/estrategia${q}`, label: "Estratégia" },
    { to: `/piloto${q}`, label: "Piloto automático" },
    { to: `/criativos${q}`, label: "Criativos" },
    { to: `/materiais${q}`, label: "Materiais" },
    { to: `/relatorios${q}`, label: "Relatórios" },
    { to: `/alertas${q}`, label: "Alertas", badge: critical },
    { to: `/configuracoes${q}`, label: "Configurações" },
  ];
  const links = role === "copy" ? all.filter((l) => pagesOf(access).includes(l.to.split(/[/?]/)[1])) : all;

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand"><BrandMark /><span className="brand-name">Impacto <span>Ads</span></span></div>
        <nav className="nav">
          {links.map((l) => (
            <div key={l.label} className={`${"group" in l && l.group ? "nav-group" : ""}${"endGroup" in l && l.endGroup ? " nav-end" : ""}`}>
              {"group" in l && l.group && <p className="nav-label">{l.group}</p>}
              <NavLink to={l.to} end={l.end} className={({ isActive }) => (isActive ? "active" : "")}>
                {l.label}
                {l.badge ? <span className="pill">{l.badge}</span> : null}
              </NavLink>
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <span>{email}</span>
          <NavLink to={`/conta${q}`} style={{ color: "#b5b1ac" }}>Alterar senha</NavLink>
          {!DEMO && <button onClick={() => supabase.auth.signOut()}>Sair</button>}
        </div>
      </aside>
      <div>
        <div className="mobile-bar">
          <div className="brand"><BrandMark /><span className="brand-name">Impacto <span>Ads</span></span></div>
          <nav>
            {links.map((l) => (
              <NavLink key={l.label} to={l.to} end={l.end} className={({ isActive }) => (isActive ? "active" : "")}>
                {l.label}{l.badge ? ` (${l.badge})` : ""}
              </NavLink>
            ))}
          </nav>
        </div>
        <main className="main"><Outlet /></main>
      </div>
    </div>
  );
}
