// Agentes: quadro de decisões, criativos da semana, Gestor IA, orquestrador e financeiro
import { DEMO, FUNCTIONS_URL, supabase } from "./supabase";
import type { CreativeAsset } from "./autopilot";

export type DecisionStatus = "esperando" | "aprovado" | "executando" | "aguardando" | "decidido" | "recusado" | "falhou";
export interface Decision {
  id: string; client_id: string | null; source: string; ext_source?: string | null; ext_id?: string | null; ext_client?: string | null; due_date?: string | null; autonomy?: string | null; agent: string; title: string; rationale: string | null;
  action: { type: string; asset_name?: string; ad_name?: string; thumb?: string | null; amount?: number | null; text?: string; ad_account_id?: string; [k: string]: unknown };
  evidence: Record<string, unknown>;
  expected: { text?: string; window_days?: number; baseline?: { cost: number | null; results: number; kind: string } | null };
  result: { text?: string; verdict?: "melhorou" | "piorou" | "neutro"; delta_pct?: number | null } | null;
  status: DecisionStatus; error: string | null; bundle_id: string | null;
  created_at: string; decided_at: string | null; decided_by: string | null; executed_at: string | null; measure_at: string | null; closed_at: string | null;
}
export interface WeekCreative extends CreativeAsset { week_of: string | null; notes: string | null; ai_review: AiReview | null; reviewed_at: string | null }
export interface AiReview { nota?: number; pontos_fortes?: string; riscos?: string; recomendacao?: "lancar" | "segurar" | "descartar"; por_que?: string }
export interface AdLine { id: string; name: string; status: string | null; thumb: string | null; spend: number; results: number; cost: number | null; prev_spend: number; prev_results: number; prev_cost: number | null; trend: number | null }
export interface Explanation {
  id: string; client_id: string; since: string; until: string; headline: string; text: string; by_ai: boolean; created_at: string;
  suggestion: { type: string; title: string; rationale?: string; expected?: string } | null;
  data: {
    kind: string; label: { one: string; many: string; cost: string }; prev_since: string; prev_until: string; target: number | null;
    totals: { now: { spend: number; res: number; impressions: number; clicks: number }; prev: { spend: number; res: number }; cost_now: number | null; cost_prev: number | null; delta_pct: number | null };
    ads: AdLine[];
  };
}
export interface Thread { id: string; client_id: string | null; agent?: string; title: string; created_at: string; updated_at: string }
export interface AgentMessage { id: string; thread_id: string; role: "user" | "agent"; agent: string | null; content: string; steps: { agent: string; did: string }[] | null; bundle_id: string | null; created_at: string }
export interface Bundle { id: string; client_id: string; title: string; summary: string | null; status: string; created_at: string; items: Decision[] }
export interface FinanceAccount {
  id: string; name: string | null; client_id: string; client_name: string; funding_display: string | null; prepaid_balance: number | null;
  avg_daily_spend: number | null; days_left: number | null; finance_status: string | null; finance_checked_at: string | null;
  last_topup_amount: number | null; last_topup_at?: string | null; last_deposit_method?: string | null; balance_updated_at: string | null;
}
export interface PaymentRequest {
  id: string; client_id: string; ad_account_id: string; amount: number; reason: string | null; balance_at: number | null; daily_spend: number | null;
  days_left: number | null; status: "aguardando_pix" | "pix_gerado" | "pago" | "expirado" | "cancelado" | "erro"; pix_code: string | null;
  pix_expires_at: string | null; generated_at: string | null; paid_at: string | null; error: string | null; created_by: string; created_at: string;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call<T>(body: Record<string, unknown>): Promise<T> {
  const { data: s } = await supabase.auth.getSession();
  const res = await fetch(`${FUNCTIONS_URL}/agents`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${s.session?.access_token ?? ""}` },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || (j && j.ok === false)) throw new Error(j.error ?? `Falha (${res.status})`);
  return j as T;
}
export const mondayOf = (d = new Date()) => {
  const b = new Date(d.getTime() - 3 * 3600_000); const w = (b.getUTCDay() + 6) % 7; b.setUTCDate(b.getUTCDate() - w);
  return b.toISOString().slice(0, 10);
};
export const shiftWeek = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 7 * n); return d.toISOString().slice(0, 10); };

export async function aiStatus(): Promise<{ ai: boolean }> { if (DEMO) return { ai: false }; return call({ action: "status" }); }

// ---------- quadro ----------
export async function getDecisions(clientId?: string | null): Promise<Decision[]> {
  if (DEMO) return demoDecisions;
  let q = supabase.from("decisions").select("*").order("created_at", { ascending: false }).limit(200);
  if (clientId) q = q.eq("client_id", clientId);
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return (data ?? []) as Decision[];
}
// clientes com algum cartão esperando decisão (ponto laranja no seletor de clientes)
export async function pendingClientIds(): Promise<Set<string>> {
  if (DEMO) return new Set(demoDecisions.filter((d) => d.status === "esperando").map((d) => d.client_id).filter(Boolean) as string[]);
  const { data } = await supabase.from("decisions").select("client_id").eq("status", "esperando").not("client_id", "is", null);
  return new Set((data ?? []).map((r) => r.client_id as string));
}
export async function decide(id: string, decision: "approve" | "reject") { if (DEMO) { await wait(500); return; } await call({ action: "decide", id, decision }); }

// ---------- criativos da semana ----------
export async function getWeekCreatives(clientId: string, week: string): Promise<WeekCreative[]> {
  if (DEMO) return [];
  const { data, error } = await supabase.from("creative_assets").select("*").eq("client_id", clientId).eq("week_of", week).eq("removed", false).order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as WeekCreative[];
}
export async function setCreativeWeek(id: string, week: string | null, notes?: string) {
  if (DEMO) return;
  const { error } = await supabase.from("creative_assets").update({ week_of: week, ...(notes !== undefined ? { notes } : {}) }).eq("id", id);
  if (error) throw new Error(error.message);
}
export async function reviewWeek(clientId: string, week: string): Promise<{ created: number; reviewed: number; by_ai: boolean; note?: string }> {
  if (DEMO) { await wait(800); return { created: 2, reviewed: 2, by_ai: false }; }
  return call({ action: "creatives_review", client_id: clientId, week_of: week });
}

// ---------- Gestor IA ----------
export async function getExplanation(clientId: string): Promise<Explanation | null> {
  if (DEMO) return demoExplanation;
  const { data, error } = await supabase.from("metric_explanations").select("*").eq("client_id", clientId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(error.message);
  return data as Explanation | null;
}
export async function explainNow(clientId: string, days = 7): Promise<Explanation> { if (DEMO) { await wait(800); return demoExplanation; } return call({ action: "explain", client_id: clientId, days }); }
export async function suggestionToBoard(explanationId: string) { if (DEMO) return; await call({ action: "suggest", explanation_id: explanationId }); }

// ---------- orquestrador ----------
export async function getThreads(clientId: string | null, agent = "theo"): Promise<Thread[]> {
  if (DEMO) return [];
  let q = supabase.from("agent_threads").select("*").eq("agent", agent);
  q = clientId ? q.eq("client_id", clientId) : q.is("client_id", null);
  const { data, error } = await q.order("updated_at", { ascending: false }).limit(30);
  if (error) throw new Error(error.message);
  return (data ?? []) as Thread[];
}
export async function getMessages(threadId: string): Promise<{ messages: AgentMessage[]; bundles: Bundle[] }> {
  const { data: msgs, error } = await supabase.from("agent_messages").select("*").eq("thread_id", threadId).order("created_at");
  if (error) throw new Error(error.message);
  const ids = (msgs ?? []).map((m) => m.bundle_id).filter(Boolean) as string[];
  if (!ids.length) return { messages: (msgs ?? []) as AgentMessage[], bundles: [] };
  const [{ data: bs }, { data: items }] = await Promise.all([
    supabase.from("approval_bundles").select("*").in("id", ids),
    supabase.from("decisions").select("*").in("bundle_id", ids).order("created_at"),
  ]);
  const bundles = (bs ?? []).map((b) => ({ ...b, items: (items ?? []).filter((i) => i.bundle_id === b.id) })) as Bundle[];
  return { messages: (msgs ?? []) as AgentMessage[], bundles };
}
export async function orchestrate(clientId: string | null, message: string, threadId?: string | null, agent = "theo"): Promise<{ thread_id: string; bundle_id: string | null; by_ai: boolean }> {
  return call({ action: "orchestrate", client_id: clientId || null, message, thread_id: threadId ?? null, agent });
}
export async function decideBundle(bundleId: string, decision: "approve" | "reject", ids?: string[]) { return call({ action: "bundle_decide", bundle_id: bundleId, decision, ids }); }

export interface PortfolioRow { id: string; name: string; spend7: number; spendPrev: number; results7: number; resultsPrev: number; cpr: number | null; cprPrev: number | null; cprChange: number | null; finance: string | null; balance: number; pending: number }
export async function getPortfolio(): Promise<{ clients: PortfolioRow[]; pending_outside: number; period: { from: string; to: string } }> {
  if (DEMO) return { clients: [], pending_outside: 0, period: { from: "", to: "" } };
  return call({ action: "portfolio" });
}

// ---------- financeiro ----------
export async function getFinance(): Promise<{ accounts: FinanceAccount[]; requests: PaymentRequest[] }> {
  if (DEMO) return demoFinance;
  const [{ data: accs, error }, { data: reqs, error: e2 }] = await Promise.all([
    supabase.from("ad_accounts").select("id, name, client_id, funding_display, prepaid_balance, avg_daily_spend, days_left, finance_status, finance_checked_at, last_topup_amount, last_topup_at, last_deposit_method, balance_updated_at, clients!inner(name, active)").eq("clients.active", true),
    supabase.from("payment_requests").select("*").order("created_at", { ascending: false }).limit(300),
  ]);
  if (error || e2) throw new Error((error ?? e2)!.message);
  const accounts = (accs ?? []).map((a) => ({ ...a, client_name: (a.clients as unknown as { name: string }).name })) as FinanceAccount[];
  return { accounts, requests: (reqs ?? []) as PaymentRequest[] };
}
export async function getClientFinance(clientId: string): Promise<{ accounts: FinanceAccount[]; requests: PaymentRequest[] }> {
  if (DEMO) return { accounts: demoFinance.accounts.slice(0, 1), requests: demoFinance.requests.slice(0, 1) };
  const [{ data: accs }, { data: reqs }] = await Promise.all([
    supabase.from("ad_accounts").select("id, name, client_id, funding_display, prepaid_balance, avg_daily_spend, days_left, finance_status, finance_checked_at, last_topup_amount, last_topup_at, last_deposit_method, balance_updated_at").eq("client_id", clientId),
    supabase.from("payment_requests").select("*").eq("client_id", clientId).order("created_at", { ascending: false }).limit(10),
  ]);
  return { accounts: (accs ?? []).map((a) => ({ ...a, client_name: "" })) as FinanceAccount[], requests: (reqs ?? []) as PaymentRequest[] };
}
export async function requestTopup(accountId: string, amount?: number | null) { if (DEMO) return; await call({ action: "finance_request", ad_account_id: accountId, amount: amount ?? null }); }
export async function cancelTopup(id: string) { if (DEMO) return; await call({ action: "finance_cancel", id }); }
export async function runFinance() { if (DEMO) return; await call({ action: "finance_daily" }); await call({ action: "finance_payments" }); }
export const billingLink = (accountId: string) => `https://business.facebook.com/billing_hub/payment_activity?asset_id=${accountId.replace(/^act_/, "")}`;

// ---------- demonstração ----------
const now = new Date().toISOString();
const demoDecisions: Decision[] = [
  { id: "d1", client_id: "c1", source: "criativos", agent: "Gestor IA", title: "Subir o criativo \"Reels depoimento\"", rationale: "Criativo da semana ainda fora do ar. Entra no conjunto com o melhor custo por conversa dos últimos 14 dias.", action: { type: "launch_creative", asset_name: "Reels depoimento", thumb: null }, evidence: {}, expected: { text: "Trazer conversas a até R$ 12,00 em 3 dias", window_days: 3 }, result: null, status: "esperando", error: null, bundle_id: null, created_at: now, decided_at: null, decided_by: null, executed_at: null, measure_at: null, closed_at: null },
  { id: "d2", client_id: "c1", source: "gestor", agent: "Gestor IA", title: "Pausar \"AD 04 — carrossel\"", rationale: "R$ 182,00 na semana com 2 conversas (R$ 91,00 cada), contra R$ 14,20 da conta.", action: { type: "pause_ad", ad_name: "AD 04 — carrossel", thumb: null }, evidence: {}, expected: { text: "Custo por conversa da conta cair em 3 dias", window_days: 3 }, result: null, status: "aguardando", error: null, bundle_id: null, created_at: now, decided_at: now, decided_by: "filipe", executed_at: now, measure_at: now, closed_at: null },
  { id: "d3", client_id: "c1", source: "criativos", agent: "Gestor IA", title: "Subir o criativo \"Antes e depois\"", rationale: "", action: { type: "launch_creative", asset_name: "Antes e depois", thumb: null }, evidence: {}, expected: { window_days: 3 }, result: { verdict: "melhorou", delta_pct: -18, text: "Custo por conversa da conta R$ 15,10 → R$ 12,40 (−18%) em 3 dias; o anúncio novo trouxe 21 conversas." }, status: "decidido", error: null, bundle_id: null, created_at: now, decided_at: now, decided_by: "filipe", executed_at: now, measure_at: now, closed_at: now },
];
const demoExplanation: Explanation = {
  id: "e1", client_id: "c1", since: "2026-12-20", until: "2026-12-26", headline: "Custo por lead caiu 20% (R$ 11,35 → R$ 9,09)",
  text: "\"Novo anúncio de Leads\" trouxe 12 leads a mais (14 → 26) com R$ 209,65 investidos, R$ 8,06 cada. \"AD 02\" trouxe 2 leads a menos (26 → 24).", by_ai: false, created_at: now,
  suggestion: null,
  data: { kind: "lead", label: { one: "lead", many: "leads", cost: "custo por lead" }, prev_since: "2026-12-13", prev_until: "2026-12-19", target: null,
    totals: { now: { spend: 454.41, res: 50, impressions: 19667, clicks: 344 }, prev: { spend: 453.88, res: 40 }, cost_now: 9.09, cost_prev: 11.35, delta_pct: -19.9 },
    ads: [
      { id: "a1", name: "Novo anúncio de Leads", status: "ACTIVE", thumb: null, spend: 209.65, results: 26, cost: 8.06, prev_spend: 209.63, prev_results: 14, prev_cost: 14.97, trend: -46 },
      { id: "a2", name: "AD 02", status: "ACTIVE", thumb: null, spend: 244.76, results: 24, cost: 10.2, prev_spend: 244.25, prev_results: 26, prev_cost: 9.39, trend: 8.6 },
    ] },
};
const demoFinance = {
  accounts: [
    { id: "act_1", name: "PM Logística", client_id: "c1", client_name: "PM Logística", funding_display: "Saldo disponível (R$159,06 BRL)", prepaid_balance: 159.06, avg_daily_spend: 64.92, days_left: 2.5, finance_status: "recarregar", finance_checked_at: now, last_topup_amount: null, balance_updated_at: now },
    { id: "act_2", name: "Rispoli", client_id: "c2", client_name: "Rispoli", funding_display: "Saldo disponível (R$341,01 BRL)", prepaid_balance: 341.01, avg_daily_spend: 25.4, days_left: 13.4, finance_status: "ok", finance_checked_at: now, last_topup_amount: 300, balance_updated_at: now },
    { id: "act_3", name: "Cama Carro", client_id: "c3", client_name: "Cama Carro", funding_display: "Mastercard *6120", prepaid_balance: null, avg_daily_spend: 140, days_left: null, finance_status: "pos_pago", finance_checked_at: now, last_topup_amount: null, balance_updated_at: now },
  ] as FinanceAccount[],
  requests: [
    { id: "p1", client_id: "c1", ad_account_id: "act_1", amount: 500, reason: "Saldo de R$ 159,06 dura ~2.5 dias no ritmo de R$ 64,92/dia.", balance_at: 159.06, daily_spend: 64.92, days_left: 2.5, status: "pix_gerado", pix_code: "00020101021226870014br.gov.bcb.pix2565qrcode.exemplo", pix_expires_at: now, generated_at: now, paid_at: null, error: null, created_by: "Agente financeiro", created_at: now },
  ] as PaymentRequest[],
};

// contadores da barra lateral: cartões esperando decisão e contas sem saldo / com Pix a pagar
export async function agentCounts(): Promise<{ pending: number; money: number }> {
  if (DEMO) return { pending: 1, money: 1 };
  const [d, a] = await Promise.all([
    supabase.from("decisions").select("id", { count: "exact", head: true }).eq("status", "esperando"),
    supabase.from("ad_accounts").select("id", { count: "exact", head: true }).in("finance_status", ["sem_saldo", "recarregar"]),
  ]);
  return { pending: d.count ?? 0, money: a.count ?? 0 };
}
