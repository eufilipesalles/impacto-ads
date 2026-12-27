// A equipe de agentes: nome, papel, cor do painel e avatar de cada um
import type { ReactNode } from "react";
import { FILIPE_SVG } from "./filipeAvatar";

export type AgentKey = "theo" | "nina" | "caio";
export interface NavItem { to: string; label: string; icon: IconName; badge?: "pending" | "money" | "alerts" }
export interface Agent { key: AgentKey; name: string; role: string; home: string; tint: string; tintDark: string; nav: NavItem[]; routes: string[] }

export const CREW: Agent[] = [
  {
    key: "theo", name: "Theo", role: "Orquestrador", home: "/orquestrador", tint: "#e7edf1", tintDark: "#161c20",
    nav: [
      { to: "/orquestrador", label: "Plano da semana", icon: "spark" },
      { to: "/estrategia", label: "Estratégia", icon: "target" },
      { to: "/piloto", label: "Piloto automático", icon: "bolt" },
    ],
    routes: ["/orquestrador", "/estrategia", "/piloto"],
  },
  {
    key: "nina", name: "Filipe", role: "Gestor de tráfego", home: "/gestor", tint: "#f4ece5", tintDark: "#1f1915",
    nav: [
      { to: "/gestor", label: "Métricas", icon: "chart" },
      { to: "/criativos-semana", label: "Criativos da semana", icon: "image" },
      { to: "/decisoes", label: "Decisões", icon: "check", badge: "pending" },
      { to: "/criativos", label: "Biblioteca", icon: "layers" },
      { to: "/relatorios", label: "Relatórios", icon: "doc" },
    ],
    routes: ["/gestor", "/criativos-semana", "/decisoes", "/criativos", "/relatorios"],
  },
  {
    key: "caio", name: "Caio", role: "Financeiro", home: "/financeiro", tint: "#e8f0ea", tintDark: "#151d18",
    nav: [
      { to: "/financeiro", label: "Saldos e Pix", icon: "wallet", badge: "money" },
      { to: "/alertas", label: "Alertas", icon: "bell", badge: "alerts" },
    ],
    routes: ["/financeiro", "/alertas"],
  },
];

// nome que vem do banco ("Gestor IA", "Financeiro"…) → agente da equipe
export function agentOf(label: string | null | undefined): Agent | null {
  const l = (label ?? "").toLowerCase();
  if (l.includes("orquestr")) return CREW[0];
  if (l.includes("gestor") || l.includes("criativ")) return CREW[1];
  if (l.includes("financ")) return CREW[2];
  return null;
}
export const agentLabel = (label: string | null | undefined) => { const a = agentOf(label); return a ? a.name : label ?? "Theo"; };

// ---------- Avatares (ilustrações próprias) ----------
const LOOK: Record<AgentKey, { bg: string; skin: string; hair: string; shirt: string; style: "wave" | "bun" | "short" | "fade" }> = {
  theo: { bg: "#cfdde8", skin: "#e9b98f", hair: "#2a2f45", shirt: "#3d6fb6", style: "wave" },
  nina: { bg: "#f6d7c3", skin: "#d9a273", hair: "#2b1d16", shirt: "#e0703a", style: "fade" },
  caio: { bg: "#cfe5d5", skin: "#f0c7a1", hair: "#8a5a2b", shirt: "#2f8a5b", style: "short" },
};

export function AgentAvatar({ agent, size = 40, full = false }: { agent: AgentKey; size?: number; full?: boolean }) {
  if (agent === "nina") {
    if (full) {
      // de pé, corpo inteiro, sem moldura
      return <svg width={size} height={size * 1.42} viewBox="22 6 76 162" aria-hidden="true" className="avatar full" dangerouslySetInnerHTML={{ __html: FILIPE_SVG }} />;
    }
    // busto dentro do círculo
    return (
      <svg width={size} height={size} viewBox="28 8 64 64" aria-hidden="true" className="avatar">
        <defs>
          <radialGradient id="fl-bg" cx="50%" cy="35%" r="70%"><stop offset="0" stop-color="#ffe3cf" /><stop offset="1" stop-color="#f6c7a6" /></radialGradient>
          <clipPath id="fl-clip"><circle cx="60" cy="40" r="32" /></clipPath>
        </defs>
        <circle cx="60" cy="40" r="32" fill="url(#fl-bg)" />
        <g clipPath="url(#fl-clip)" dangerouslySetInnerHTML={{ __html: FILIPE_SVG }} />
      </svg>
    );
  }
  const k = LOOK[agent];
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" className="avatar">
      <circle cx="32" cy="32" r="32" fill={k.bg} />
      <clipPath id={`av-${agent}`}><circle cx="32" cy="32" r="32" /></clipPath>
      <g clipPath={`url(#av-${agent})`}>
        <path d="M10 66c2-13 11-19 22-19s20 6 22 19z" fill={k.shirt} />
        <rect x="27" y="38" width="10" height="10" rx="4" fill={k.skin} />
        {k.style === "bun" && <circle cx="32" cy="12" r="7" fill={k.hair} />}
        <ellipse cx="32" cy="29" rx="13" ry="14.5" fill={k.skin} />
        {k.style === "wave" && <path d="M18 28c-1-10 6-16 14-16 9 0 15 5 14 15-3-5-7-7-12-6-5 1-9 0-11-3-2 3-3 6-5 10z" fill={k.hair} />}
        {k.style === "bun" && <path d="M18.5 30c-1.5-11 5.5-17 13.5-17s15 6 13.5 17c-2-6-6-9-13.5-9.5C25 20.5 21 24 18.5 30z" fill={k.hair} />}
        {k.style === "fade" && <path d="M19 27c-.5-9.5 5.5-15 13.5-15C40 12 46 16.5 45.5 25.5c-1.5-2.5-4-4-7-4.5-3 2-8 2.5-12.5 1.5-3 .5-5.5 2-7 4.5z" fill={k.hair} />}
        {k.style === "short" && <path d="M19 26c0-9 6-13.5 13-13.5S45 17 45 26c-3-3-6-5-13-5s-10 2-13 5z" fill={k.hair} />}
        <circle cx="27" cy="30" r="1.7" fill="#1d1d1f" />
        <circle cx="37" cy="30" r="1.7" fill="#1d1d1f" />
        <path d="M27.5 36.5c2.6 2.2 6.4 2.2 9 0" stroke="#1d1d1f" strokeWidth="1.8" fill="none" strokeLinecap="round" />
        {k.style === "fade" && <path d="M20 33c1 7 6 11.5 12 11.5S43 40 44 33c-2 3.5-5 5-6.5 5.2-1.8-1.6-9.2-1.6-11 0C25 38 22 36.5 20 33z" fill={k.hair} opacity=".85" />}
        {agent === "caio" && <><circle cx="27" cy="30" r="4.2" fill="none" stroke="#1d1d1f" strokeWidth="1.4" /><circle cx="37" cy="30" r="4.2" fill="none" stroke="#1d1d1f" strokeWidth="1.4" /><path d="M31.2 30h1.6" stroke="#1d1d1f" strokeWidth="1.4" /></>}
      </g>
    </svg>
  );
}

// ---------- Ícones (traço 1.6, 20px) ----------
export type IconName = "home" | "users" | "megaphone" | "grid" | "spark" | "target" | "bolt" | "chart" | "image" | "check" | "layers" | "doc"
  | "wallet" | "bell" | "chat" | "plus" | "chevron" | "chevronUp" | "settings" | "logout" | "search" | "folder" | "key" | "panel";
const P: Record<IconName, ReactNode> = {
  home: <><path d="M3.5 9.5 10 4l6.5 5.5V16a1 1 0 0 1-1 1H12v-4.5H8V17H4.5a1 1 0 0 1-1-1z" /></>,
  users: <><circle cx="8" cy="7" r="3" /><path d="M2.5 16.5c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5" /><path d="M13 4.3a3 3 0 0 1 0 5.4M15 12.3c1.4.6 2.3 2 2.6 4.2" /></>,
  megaphone: <><path d="M3.5 8v4h2.5l6 3.5v-11L6 8z" /><path d="M15 7.5a3.5 3.5 0 0 1 0 5" /><path d="M6 12l1 4.5h2L8.2 12.8" /></>,
  grid: <><rect x="3.5" y="3.5" width="5" height="5" rx="1.2" /><rect x="11.5" y="3.5" width="5" height="5" rx="1.2" /><rect x="3.5" y="11.5" width="5" height="5" rx="1.2" /><rect x="11.5" y="11.5" width="5" height="5" rx="1.2" /></>,
  spark: <><path d="M10 3v3M10 14v3M3 10h3M14 10h3M5.1 5.1l2.1 2.1M12.8 12.8l2.1 2.1M5.1 14.9l2.1-2.1M12.8 7.2l2.1-2.1" /></>,
  target: <><circle cx="10" cy="10" r="6.5" /><circle cx="10" cy="10" r="3" /><circle cx="10" cy="10" r=".6" /></>,
  bolt: <><path d="M11 2.5 4.5 11H10l-1 6.5L15.5 9H10z" /></>,
  chart: <><path d="M3.5 16.5h13" /><rect x="5" y="10" width="2.5" height="4.5" rx=".6" /><rect x="9" y="6.5" width="2.5" height="8" rx=".6" /><rect x="13" y="3.5" width="2.5" height="11" rx=".6" /></>,
  image: <><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="7.5" cy="8.5" r="1.4" /><path d="m3.5 14.5 4-3.5 3 2.5 2.5-2 3.5 3" /></>,
  check: <><rect x="3.5" y="3.5" width="13" height="13" rx="3" /><path d="m7 10.2 2.1 2.1L13.2 8" /></>,
  layers: <><path d="m10 3 7 3.8-7 3.8-7-3.8z" /><path d="m3 10.2 7 3.8 7-3.8M3 13.6l7 3.8 7-3.8" /></>,
  doc: <><path d="M5.5 2.5h6l3.5 3.5v10.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1V3.5a1 1 0 0 1 1-1z" /><path d="M11.5 2.5V6H15M7 10h6M7 13h4" /></>,
  wallet: <><rect x="3" y="5" width="14" height="11" rx="2" /><path d="M3 8h14M13 12h1.5" /></>,
  bell: <><path d="M5 13.5V9a5 5 0 0 1 10 0v4.5l1.5 1.5h-13z" /><path d="M8.3 17a1.9 1.9 0 0 0 3.4 0" /></>,
  chat: <><path d="M4 4.5h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H8l-4 3v-3H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1z" /></>,
  plus: <><path d="M10 4.5v11M4.5 10h11" /></>,
  chevron: <><path d="m7 8 3 3 3-3" /></>,
  chevronUp: <><path d="m7 9.5 3-3 3 3M7 13.5l3 3 3-3" /></>,
  settings: <><circle cx="10" cy="10" r="2.5" /><path d="M10 2.8v2M10 15.2v2M2.8 10h2M15.2 10h2M4.9 4.9l1.4 1.4M13.7 13.7l1.4 1.4M4.9 15.1l1.4-1.4M13.7 6.3l1.4-1.4" /></>,
  logout: <><path d="M8 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1H8" /><path d="M12 6.5 15.5 10 12 13.5M15.5 10H7.5" /></>,
  search: <><circle cx="9" cy="9" r="5" /><path d="m13 13 3.5 3.5" /></>,
  folder: <><path d="M3 6a1.5 1.5 0 0 1 1.5-1.5h3.2l1.6 1.8h6.2A1.5 1.5 0 0 1 17 7.8v6.7a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 14.5z" /></>,
  key: <><circle cx="7" cy="10" r="3.2" /><path d="M10.2 10H17M14.5 10v2.5M16.5 10v1.8" /></>,
  panel: <><rect x="3" y="3.5" width="14" height="13" rx="2" /><path d="M8 3.5v13" /></>,
};
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="icon">
      {P[name]}
    </svg>
  );
}
