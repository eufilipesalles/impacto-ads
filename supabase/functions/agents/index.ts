// Impacto Ads — agentes
//
// Ações (POST, corpo JSON):
//   { action: "creatives_review", client_id, week_of? }      → lê os criativos da semana e abre decisões no quadro
//   { action: "decide", id, decision: "approve"|"reject" }   → aprova (executa) ou recusa um cartão do quadro
//   { action: "measure" }                                    → mede decisões executadas e grava o aprendizado (cron)
//   { action: "explain", client_id, days? }                  → Gestor IA: o que mudou na semana e por quê
//   { action: "explain_all" }                                → Gestor IA para todos os clientes ativos (cron segunda)
//   { action: "suggest", explanation_id }                    → sugestão do Gestor vira cartão no quadro
//   { action: "orchestrate", client_id, message, thread_id? }→ orquestrador: planeja com os agentes e monta o pacote
//   { action: "bundle_decide", bundle_id, decision, ids? }   → aprova/recusa o pacote inteiro (ou só os itens escolhidos)
//   { action: "finance_daily" }                              → agente financeiro: saldo, dias restantes e pedidos de recarga
//   { action: "finance_payments" }                           → marca como pagos os Pix cujo saldo já entrou (cron hora a hora)
//   { action: "finance_request", ad_account_id, amount? }    → pedido de recarga manual
//   { action: "finance_cancel", id }                         → cancela um pedido de recarga
//   { action: "status" }                                     → IA ligada?
//
// Chamadas: pg_cron (x-cron-secret) ou membro da equipe logado.
// Nenhum agente mexe nas campanhas sozinho: tudo vira cartão no quadro e só executa depois do "Aprovar".

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

type Json = Record<string, unknown>;
type Kind = "purchase" | "conversation" | "lead" | "click";

const clean = (v: string | undefined) => (v ?? "").trim().replace(/^["']|["']$/g, "");
const ANTHROPIC_KEY = clean(Deno.env.get("ANTHROPIC_API_KEY"));
const AI_MODEL = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";
const SB_URL = Deno.env.get("SUPABASE_URL")!;

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const nowIso = () => new Date().toISOString();
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const brNow = () => new Date(Date.now() - 3 * 3600_000);
const brDate = (off: number) => { const d = brNow(); d.setUTCDate(d.getUTCDate() + off); return ymd(d); };
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return ymd(d); };
const mondayOf = (iso: string) => { const d = new Date(iso + "T12:00:00Z"); const w = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - w); return ymd(d); };
const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (v: number) => brl.format(v);
const pctTxt = (v: number) => `${v > 0 ? "+" : ""}${Math.round(v)}%`;

const KIND: Record<Kind, { one: string; many: string; cost: string; field: string }> = {
  purchase: { one: "venda", many: "vendas", cost: "custo por venda", field: "purchases" },
  conversation: { one: "conversa", many: "conversas", cost: "custo por conversa", field: "conversations" },
  lead: { one: "lead", many: "leads", cost: "custo por lead", field: "leads" },
  click: { one: "clique", many: "cliques", cost: "custo por clique", field: "link_clicks" },
};
const OBJ: Record<string, Kind> = { vendas: "purchase", conversas_whatsapp: "conversation", leads: "lead", trafego: "click" };

async function selectAll<T>(build: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build(from);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

// ---------------- IA ----------------
async function claude(system: string, content: Json[], maxTokens = 3000): Promise<string> {
  if (!ANTHROPIC_KEY) throw new Error("IA desligada: falta o segredo ANTHROPIC_API_KEY no Supabase.");
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": ANTHROPIC_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: maxTokens, system, messages: [{ role: "user", content }] }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`IA: ${(j as Json).error ? JSON.stringify((j as Json).error) : res.status}`);
  return ((j as Json).content as Json[] ?? []).map((b) => (b.type === "text" ? String(b.text) : "")).join("");
}
function parseJson(text: string): Json {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e < s) throw new Error("A IA não devolveu um plano em formato válido.");
  return JSON.parse(text.slice(s, e + 1));
}
const AI_RULES = `Você é parte da equipe de tráfego pago da agência Impacto (Meta Ads, Brasil). Escreva em português do Brasil, direto, sem jargão de IA.
Regras: use só os números e IDs que estão nos dados; nunca invente métricas. Uma recomendação só vale com evidência (gasto e resultados suficientes).
Com menos de 5 resultados no período, diga que a amostra é pequena. Prefira poucas ações certeiras a muitas.`;

// ---------------- dados do cliente ----------------
interface AdRow { id: string; name: string; status: string | null; effective_status: string | null; adset_id: string; campaign_id: string; ad_account_id: string; image_url: string | null; thumbnail_url: string | null }
interface Agg { spend: number; impressions: number; clicks: number; res: number; value: number }
const zero = (): Agg => ({ spend: 0, impressions: 0, clicks: 0, res: 0, value: 0 });
const cpr = (a: Agg) => (a.res > 0 ? a.spend / a.res : null);

async function clientContext(sb: SupabaseClient, clientId: string) {
  const { data: client } = await sb.from("clients").select("id, name, objective, monthly_budget, notes").eq("id", clientId).single();
  if (!client) throw new Error("Cliente não encontrado.");
  const { data: accs } = await sb.from("ad_accounts").select("id, name, account_status, prepaid_balance, funding_display, avg_daily_spend, days_left, finance_status, last_topup_amount").eq("client_id", clientId);
  const accIds = (accs ?? []).map((a) => a.id as string);
  const { data: settings } = await sb.from("autopilot_settings").select("target_cost, monthly_cap, level").eq("client_id", clientId).maybeSingle();
  return { client, accs: accs ?? [], accIds, target: num(settings?.target_cost) || null };
}

async function statsByAd(sb: SupabaseClient, accIds: string[], since: string, until: string) {
  if (!accIds.length) return { ads: [] as AdRow[], byAd: new Map<string, Json>(), rows: [] as Json[] };
  const ads = await selectAll<AdRow>((f) => sb.from("ads").select("id, name, status, effective_status, adset_id, campaign_id, ad_account_id, image_url, thumbnail_url").in("ad_account_id", accIds).range(f, f + 999));
  const rows = await selectAll<Json>((f) => sb.from("insights_daily").select("object_id, date, spend, impressions, link_clicks, conversations, leads, purchases, purchase_value")
    .eq("level", "ad").in("ad_account_id", accIds).gte("date", since).lte("date", until).range(f, f + 999));
  const byAd = new Map<string, Json>();
  for (const r of rows) {
    const e = (byAd.get(r.object_id as string) ?? { spend: 0, impressions: 0, link_clicks: 0, conversations: 0, leads: 0, purchases: 0, purchase_value: 0 }) as Record<string, number>;
    for (const k of ["spend", "impressions", "link_clicks", "conversations", "leads", "purchases", "purchase_value"]) e[k] += num(r[k]);
    byAd.set(r.object_id as string, e);
  }
  return { ads, byAd, rows };
}
function kindOf(objective: string | null, totals: Record<string, number>): Kind {
  const k = OBJ[String(objective ?? "")];
  if (k) return k;
  if (totals.purchases > 0) return "purchase";
  if (totals.conversations >= totals.leads && totals.conversations > 0) return "conversation";
  if (totals.leads > 0) return "lead";
  return "click";
}
const toAgg = (e: Json | undefined, kind: Kind): Agg => e ? ({ spend: num(e.spend), impressions: num(e.impressions), clicks: num(e.link_clicks), res: num(e[KIND[kind].field]), value: num(e.purchase_value) }) : zero();
const sum = (xs: Agg[]) => xs.reduce((t, x) => ({ spend: t.spend + x.spend, impressions: t.impressions + x.impressions, clicks: t.clicks + x.clicks, res: t.res + x.res, value: t.value + x.value }), zero());

async function learningsOf(sb: SupabaseClient, clientId: string) {
  const { data } = await sb.from("client_learnings").select("verdict, text, created_at").eq("client_id", clientId).order("created_at", { ascending: false }).limit(12);
  return data ?? [];
}

// ---------------- piloto (execução no Meta) ----------------
async function autopilot(sb: SupabaseClient, body: Json): Promise<Json> {
  const { data: secret } = await sb.rpc("get_cron_secret");
  const res = await fetch(`${SB_URL}/functions/v1/autopilot`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-secret": String(secret ?? "") },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({})) as Json;
  if (!res.ok || j.ok === false) throw new Error(String(j.error ?? `Falha ao executar no Meta (${res.status})`));
  return j;
}

// ---------------- criativos da semana ----------------
async function creativesReview(sb: SupabaseClient, clientId: string, weekOf?: string | null, who = "Gestor IA") {
  const week = mondayOf(weekOf ?? brDate(0));
  const ctx = await clientContext(sb, clientId);
  const { data: assets } = await sb.from("creative_assets").select("id, name, kind, thumbnail_url, caption, notes, used_at, ai_review, created_at")
    .eq("client_id", clientId).eq("week_of", week).eq("removed", false).order("created_at");
  if (!assets?.length) return { week, created: 0, reviewed: 0, note: "Nenhum criativo enviado nesta semana." };

  const since = brDate(-14), until = brDate(-1);
  const { ads, byAd } = await statsByAd(sb, ctx.accIds, since, until);
  const totalsRaw = [...byAd.values()].reduce((t: Record<string, number>, e) => { for (const k in e as Record<string, number>) t[k] = (t[k] ?? 0) + num((e as Json)[k]); return t; }, {} as Record<string, number>);
  const kind = kindOf(ctx.client.objective as string, totalsRaw);
  const K = KIND[kind];
  const active = ads.filter((a) => a.effective_status === "ACTIVE");
  const adStats = active.map((a) => ({ a, s: toAgg(byAd.get(a.id), kind) })).filter((x) => x.s.spend > 0);
  const tot = sum(adStats.map((x) => x.s));
  const avg = ctx.target ?? cpr(tot);

  // anúncios caros que podem dar lugar ao criativo novo (nunca o último ativo do conjunto)
  const perSet = new Map<string, number>();
  for (const a of active) perSet.set(a.adset_id, (perSet.get(a.adset_id) ?? 0) + 1);
  const losers = adStats.filter((x) => avg && x.s.spend >= 2 * avg && (x.s.res === 0 || (cpr(x.s) ?? 0) > 1.6 * avg) && (perSet.get(x.a.adset_id) ?? 0) > 1)
    .sort((a, b) => (cpr(b.s) ?? 1e9) - (cpr(a.s) ?? 1e9)).slice(0, 2);

  const { data: open } = await sb.from("decisions").select("creative_id, action").eq("client_id", clientId).in("status", ["esperando", "aprovado", "executando"]);
  const busyCreative = new Set((open ?? []).map((d) => d.creative_id).filter(Boolean));
  const busyAd = new Set((open ?? []).map((d) => (d.action as Json)?.ad_id).filter(Boolean));

  const evidence = { period: { since, until }, kind, avg_cost: avg, active_ads: active.length, spend_14d: Math.round(tot.spend), results_14d: tot.res };
  const out: Json[] = [];
  let reviews: Json[] = [];
  let byAi = false;

  if (ANTHROPIC_KEY) {
    try {
      const learnings = await learningsOf(sb, clientId);
      const table = adStats.sort((a, b) => b.s.spend - a.s.spend).slice(0, 15).map((x) => ({
        ad_id: x.a.id, nome: x.a.name, gasto: Math.round(x.s.spend), resultados: x.s.res, custo: cpr(x.s) ? Math.round(cpr(x.s)! * 100) / 100 : null,
      }));
      const content: Json[] = [];
      for (const a of assets) {
        if (a.thumbnail_url) content.push({ type: "image", source: { type: "url", url: a.thumbnail_url } });
        content.push({ type: "text", text: `Criativo asset_id=${a.id} · "${a.name}" · ${a.kind}${a.caption ? ` · legenda: ${a.caption}` : ""}${a.notes ? ` · nota da equipe: ${a.notes}` : ""}${a.used_at ? " · JÁ ESTÁ NO AR" : ""}` });
      }
      content.push({ type: "text", text: `Cliente: ${ctx.client.name}. Resultado que importa: ${K.many} (${K.cost}). Meta de custo: ${ctx.target ? money(ctx.target) : "sem meta, use a média"}.
Anúncios ativos (14 dias): ${JSON.stringify(table)}
Média da conta: ${avg ? money(avg) : "sem resultados"} por ${K.one}.
Aprendizados anteriores deste cliente: ${JSON.stringify(learnings.map((l) => l.text))}

Para cada criativo novo, avalie gancho, clareza da oferta, chamada para ação e encaixe com o que já performa. Depois proponha decisões.
Responda SÓ com JSON: {"reviews":[{"asset_id","nota":1-10,"pontos_fortes":"","riscos":"","recomendacao":"lancar|segurar|descartar","por_que":""}],
"decisions":[{"type":"launch_creative","asset_id","title","rationale","expected":"o que deve acontecer em 3 dias"} | {"type":"pause_ad","ad_id","title","rationale","expected"}]}
Só use pause_ad com ad_id da tabela, quando houver evidência de custo alto e o criativo novo puder ocupar o lugar.` });
      const j = parseJson(await claude(AI_RULES, content, 3500));
      reviews = (j.reviews as Json[]) ?? [];
      const ids = new Set(assets.map((a) => a.id)), adIds = new Set(active.map((a) => a.id));
      for (const d of (j.decisions as Json[]) ?? []) {
        if (d.type === "launch_creative" && ids.has(String(d.asset_id))) out.push(d);
        if (d.type === "pause_ad" && adIds.has(String(d.ad_id))) out.push(d);
      }
      byAi = true;
    } catch (e) { console.error("IA criativos:", e); }
  }
  if (!byAi) {
    // sem IA: todo criativo novo ainda fora do ar vira proposta; os anúncios mais caros viram proposta de pausa
    for (const a of assets.filter((x) => !x.used_at)) out.push({
      type: "launch_creative", asset_id: a.id, title: `Subir o criativo "${a.name}"`,
      rationale: `Criativo da semana ainda fora do ar. Entra no conjunto com o melhor ${K.cost} dos últimos 14 dias, com o texto do anúncio que mais converte.`,
      expected: `Gastar e trazer ${K.many} a até ${avg ? money(avg * 1.2) : "a média da conta"} nos primeiros 3 dias`,
    });
    for (const l of losers) out.push({
      type: "pause_ad", ad_id: l.a.id, title: `Pausar "${l.a.name}" para dar lugar ao criativo novo`,
      rationale: `${money(l.s.spend)} em 14 dias com ${l.s.res} ${l.s.res === 1 ? K.one : K.many}${cpr(l.s) ? ` (${money(cpr(l.s)!)} cada)` : ""}, contra ${money(avg!)} da conta.`,
      expected: `${K.cost} da conta cair nos próximos 3 dias`,
    });
  }

  let created = 0;
  const assetBy = new Map(assets.map((a) => [a.id, a]));
  for (const d of out) {
    if (d.type === "launch_creative" && busyCreative.has(String(d.asset_id))) continue;
    if (d.type === "pause_ad" && busyAd.has(String(d.ad_id))) continue;
    const ad = d.type === "pause_ad" ? active.find((a) => a.id === d.ad_id) : null;
    const { error } = await sb.from("decisions").insert({
      client_id: clientId, source: "criativos", agent: "Gestor IA",
      title: String(d.title ?? (d.type === "launch_creative" ? `Subir "${assetBy.get(String(d.asset_id))?.name}"` : `Pausar "${ad?.name}"`)),
      rationale: String(d.rationale ?? ""),
      action: d.type === "launch_creative" ? { type: "launch_creative", asset_id: d.asset_id, asset_name: assetBy.get(String(d.asset_id))?.name, thumb: assetBy.get(String(d.asset_id))?.thumbnail_url }
        : { type: "pause_ad", ad_id: d.ad_id, ad_name: ad?.name, thumb: ad?.thumbnail_url ?? ad?.image_url },
      evidence: { ...evidence, week },
      expected: { metric: "cost", direction: "down", text: String(d.expected ?? ""), window_days: 3 },
      creative_id: d.type === "launch_creative" ? d.asset_id : null,
    });
    if (!error) created++;
  }
  for (const a of assets) {
    const r = reviews.find((x) => x.asset_id === a.id);
    await sb.from("creative_assets").update({ reviewed_at: nowIso(), ...(r ? { ai_review: r } : {}) }).eq("id", a.id);
  }
  return { week, created, reviewed: assets.length, by_ai: byAi, who };
}

// ---------------- quadro: decidir, executar, medir ----------------
async function baselineFor(sb: SupabaseClient, d: Json, days = 7) {
  const ctx = await clientContext(sb, d.client_id as string);
  const since = brDate(-days), until = brDate(-1);
  const { byAd } = await statsByAd(sb, ctx.accIds, since, until);
  const totalsRaw = [...byAd.values()].reduce((t: Record<string, number>, e) => { for (const k in e as Record<string, number>) t[k] = (t[k] ?? 0) + num((e as Json)[k]); return t; }, {} as Record<string, number>);
  const kind = kindOf(ctx.client.objective as string, totalsRaw);
  const tot = toAgg(totalsRaw, kind);
  return { since, until, kind, spend: Math.round(tot.spend * 100) / 100, results: tot.res, cost: cpr(tot), per_day: tot.res / days };
}

async function executeDecision(sb: SupabaseClient, d: Json, who: string): Promise<Json> {
  const a = (d.action as Json) ?? {};
  switch (a.type) {
    case "launch_creative": {
      const r = await autopilot(sb, { action: "add_creative", asset_id: a.asset_id, mode: "now", ...(a.adset_id ? { adset_id: a.adset_id } : {}), ...(a.campaign_id ? { campaign_id: a.campaign_id } : {}) });
      const { data: act } = r.id ? await sb.from("autopilot_actions").select("result").eq("id", r.id).maybeSingle() : { data: null };
      return { autopilot_id: r.id, target: r.target, ad_id: (act?.result as Json)?.ad_id ?? null };
    }
    case "pause_ad": {
      const r = await autopilot(sb, { action: "manual", object_type: "ad", object_id: a.ad_id, kind: "pause", note: `quadro de decisões (${who})` });
      return { autopilot_id: r.id };
    }
    case "activate_ad": {
      const r = await autopilot(sb, { action: "manual", object_type: "ad", object_id: a.ad_id, kind: "activate", note: `quadro de decisões (${who})` });
      return { autopilot_id: r.id };
    }
    case "set_budget": {
      const r = await autopilot(sb, { action: "manual", object_type: a.object_type ?? "campaign", object_id: a.object_id, kind: "set_budget", amount: a.amount, note: `quadro de decisões (${who})` });
      return { autopilot_id: r.id };
    }
    case "finance_topup": {
      const { data: open } = await sb.from("payment_requests").select("id").eq("ad_account_id", String(a.ad_account_id)).in("status", ["aguardando_pix", "pix_gerado"]).maybeSingle();
      if (open) return { payment_request_id: open.id, already: true };
      const pr = await financeRequest(sb, String(a.ad_account_id), num(a.amount) || null, who);
      return { payment_request_id: pr.id };
    }
    default: return {};   // client_message / note: aprovado = pronto para usar
  }
}

async function decide(sb: SupabaseClient, id: string, decision: string, who: string) {
  const { data: d } = await sb.from("decisions").select("*").eq("id", id).single();
  if (!d) throw new Error("Cartão não encontrado.");
  if (d.status !== "esperando") throw new Error("Este cartão já foi decidido.");
  if (decision === "reject") {
    await sb.from("decisions").update({ status: "recusado", decided_at: nowIso(), decided_by: who, closed_at: nowIso() }).eq("id", id);
    if (d.client_id) await sb.from("client_learnings").insert({ client_id: d.client_id, decision_id: id, verdict: "recusado", text: `A equipe recusou: ${d.title}.` });
    await bundleStatus(sb, d.bundle_id);
    return { ok: true, status: "recusado" };
  }
  await sb.from("decisions").update({ status: "executando", decided_at: nowIso(), decided_by: who }).eq("id", id);
  try {
    const type = String((d.action as Json)?.type ?? "note");
    const measurable = ["launch_creative", "pause_ad", "activate_ad", "set_budget"].includes(type);
    const baseline = measurable ? await baselineFor(sb, d) : null;
    const res = await executeDecision(sb, d, who);
    const win = num((d.expected as Json)?.window_days) || (type === "set_budget" ? 4 : 3);
    await sb.from("decisions").update({
      status: measurable ? "aguardando" : "decidido", executed_at: nowIso(), autopilot_id: res.autopilot_id ?? null,
      action: { ...(d.action as Json), ...res }, expected: { ...(d.expected as Json), baseline, window_days: win },
      measure_at: measurable ? new Date(Date.now() + (win + 1) * 86400_000).toISOString() : null,
      closed_at: measurable ? null : nowIso(), error: null,
    }).eq("id", id);
    await bundleStatus(sb, d.bundle_id);
    return { ok: true, status: measurable ? "aguardando" : "decidido", result: res };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await sb.from("decisions").update({ status: "falhou", error: msg }).eq("id", id);
    await bundleStatus(sb, d.bundle_id);
    return { ok: false, error: msg };
  }
}

async function bundleStatus(sb: SupabaseClient, bundleId: unknown) {
  if (!bundleId) return;
  const { data: items } = await sb.from("decisions").select("status").eq("bundle_id", bundleId);
  const st = (items ?? []).map((i) => i.status);
  const pending = st.filter((s) => s === "esperando").length;
  const rejected = st.filter((s) => s === "recusado").length;
  const status = pending === st.length ? "esperando" : pending > 0 ? "parcial" : rejected === st.length ? "recusado" : "aprovado";
  await sb.from("approval_bundles").update({ status }).eq("id", bundleId);
}

async function measure(sb: SupabaseClient) {
  const { data: due } = await sb.from("decisions").select("*").eq("status", "aguardando").lte("measure_at", nowIso()).limit(50);
  let closed = 0;
  for (const d of due ?? []) {
    try {
      const exp = (d.expected as Json) ?? {};
      const base = (exp.baseline as Json) ?? {};
      const win = num(exp.window_days) || 3;
      const start = ymd(new Date(new Date(d.executed_at).getTime() - 3 * 3600_000));
      const since = addDays(start, 1), until = [addDays(start, win), brDate(-1)].sort()[0];
      const ctx = await clientContext(sb, d.client_id);
      const { byAd } = await statsByAd(sb, ctx.accIds, since, until);
      const kind = (base.kind as Kind) ?? "click";
      const all = sum([...byAd.values()].map((e) => toAgg(e, kind)));
      const days = Math.max(1, (new Date(until).getTime() - new Date(since).getTime()) / 86400_000 + 1);
      const nowCost = cpr(all), baseCost = num(base.cost) || null;
      const delta = nowCost && baseCost ? (nowCost / baseCost - 1) * 100 : null;
      const a = (d.action as Json) ?? {};
      const own = a.ad_id && a.type === "launch_creative" ? toAgg(byAd.get(String(a.ad_id)), kind) : null;
      let verdict = "neutro";
      if (delta !== null) verdict = delta <= -10 ? "melhorou" : delta >= 10 ? "piorou" : "neutro";
      else if (!all.res && all.spend > 0) verdict = "piorou";
      const K = KIND[kind];
      const txt = `${d.title}: ${K.cost} da conta ${baseCost ? money(baseCost) : "—"} → ${nowCost ? money(nowCost) : "sem resultado"}${delta !== null ? ` (${pctTxt(delta)})` : ""} em ${days} dias` +
        (own ? `; o anúncio novo gastou ${money(own.spend)} e trouxe ${own.res} ${own.res === 1 ? K.one : K.many}${cpr(own) ? ` (${money(cpr(own)!)} cada)` : ""}` : "") + ".";
      await sb.from("decisions").update({
        status: "decidido", closed_at: nowIso(),
        result: { since, until, cost: nowCost, results: all.res, spend: Math.round(all.spend * 100) / 100, per_day: all.res / days, delta_pct: delta, verdict, own, text: txt },
      }).eq("id", d.id);
      await sb.from("client_learnings").insert({ client_id: d.client_id, decision_id: d.id, verdict, text: txt });
      closed++;
    } catch (e) { console.error("medir", d.id, e); }
  }
  return { closed, checked: (due ?? []).length };
}

// ---------------- Gestor IA: explicação das métricas ----------------
async function explain(sb: SupabaseClient, clientId: string, days = 7, useAi = true) {
  const ctx = await clientContext(sb, clientId);
  const until = brDate(-1), since = addDays(until, -(days - 1));
  const pUntil = addDays(since, -1), pSince = addDays(pUntil, -(days - 1));
  const { ads, byAd: now } = await statsByAd(sb, ctx.accIds, since, until);
  const { byAd: prev } = await statsByAd(sb, ctx.accIds, pSince, pUntil);
  const totalsRaw = [...now.values(), ...prev.values()].reduce((t: Record<string, number>, e) => { for (const k in e as Record<string, number>) t[k] = (t[k] ?? 0) + num((e as Json)[k]); return t; }, {} as Record<string, number>);
  const kind = kindOf(ctx.client.objective as string, totalsRaw);
  const K = KIND[kind];
  const adBy = new Map(ads.map((a) => [a.id, a]));
  const ids = new Set([...now.keys(), ...prev.keys()]);
  const rows = [...ids].map((id) => {
    const n = toAgg(now.get(id), kind), p = toAgg(prev.get(id), kind), a = adBy.get(id);
    return { id, name: a?.name ?? id, status: a?.effective_status ?? null, adset_id: a?.adset_id, campaign_id: a?.campaign_id, thumb: a?.thumbnail_url ?? a?.image_url ?? null, now: n, prev: p };
  });
  const N = sum(rows.map((r) => r.now)), P = sum(rows.map((r) => r.prev));
  const cN = cpr(N), cP = cpr(P);
  const delta = cN && cP ? (cN / cP - 1) * 100 : null;
  const data = {
    kind, label: K, since, until, prev_since: pSince, prev_until: pUntil, target: ctx.target,
    totals: { now: N, prev: P, cost_now: cN, cost_prev: cP, delta_pct: delta },
    ads: rows.sort((a, b) => b.now.spend - a.now.spend).slice(0, 12).map((r) => ({
      id: r.id, name: r.name, status: r.status, thumb: r.thumb, spend: r.now.spend, results: r.now.res, cost: cpr(r.now),
      prev_spend: r.prev.spend, prev_results: r.prev.res, prev_cost: cpr(r.prev),
      trend: cpr(r.now) && cpr(r.prev) ? (cpr(r.now)! / cpr(r.prev)! - 1) * 100 : null,
    })),
  };

  // motivos calculados: quem mais pesou na mudança de resultados e de custo
  const drivers = rows.map((r) => ({ r, dRes: r.now.res - r.prev.res, dSpend: r.now.spend - r.prev.spend })).sort((a, b) => Math.abs(b.dRes) - Math.abs(a.dRes));
  const top = drivers.slice(0, 2).filter((x) => x.dRes !== 0 || x.dSpend !== 0);
  let headline = !N.spend ? "Sem investimento na semana"
    : delta === null ? `${N.res} ${N.res === 1 ? K.one : K.many} na semana com ${money(N.spend)} investidos`
    : `${K.cost[0].toUpperCase() + K.cost.slice(1)} ${delta < 0 ? "caiu" : "subiu"} ${Math.abs(Math.round(delta))}% (${money(cP!)} → ${money(cN!)})`;
  let text = !N.spend ? "As campanhas não gastaram nos últimos 7 dias. Confira saldo e status das campanhas." :
    top.map((x) => `"${x.r.name}" trouxe ${Math.abs(x.dRes)} ${Math.abs(x.dRes) === 1 ? K.one : K.many} a ${x.dRes >= 0 ? "mais" : "menos"} (${x.r.prev.res} → ${x.r.now.res}) com ${money(x.r.now.spend)} investidos${cpr(x.r.now) ? `, ${money(cpr(x.r.now)!)} cada` : ""}.`).join(" ") +
    (N.res < 5 ? " Amostra pequena: menos de 5 resultados na semana." : "");
  // sugestão calculada: pausar o anúncio mais caro quando outro do conjunto está indo bem
  let suggestion: Json | null = null;
  const avg = ctx.target ?? cN;
  const live = rows.filter((r) => r.status === "ACTIVE");
  const worst = avg ? live.filter((r) => r.now.spend >= 2 * avg && (r.now.res === 0 || (cpr(r.now) ?? 0) > 1.6 * avg)
    && live.some((o) => o.id !== r.id && o.adset_id === r.adset_id && o.now.res > 0)).sort((a, b) => b.now.spend - a.now.spend)[0] : undefined;
  if (worst) suggestion = { type: "pause_ad", ad_id: worst.id, ad_name: worst.name, thumb: worst.thumb, title: `Pausar "${worst.name}"`,
    rationale: `${money(worst.now.spend)} na semana com ${worst.now.res} ${worst.now.res === 1 ? K.one : K.many}${cpr(worst.now) ? ` (${money(cpr(worst.now)!)} cada)` : ""}, contra ${money(avg!)} da conta. Outro anúncio do mesmo conjunto está convertendo.`,
    expected: `${K.cost} da conta cair nos próximos 3 dias` };

  let byAi = false;
  if (useAi && ANTHROPIC_KEY && N.spend > 0) {
    try {
      const learnings = await learningsOf(sb, clientId);
      const j = parseJson(await claude(AI_RULES, [{ type: "text", text: `Cliente: ${ctx.client.name}. Resultado: ${K.many}. Meta: ${ctx.target ? money(ctx.target) : "sem meta"}.
Semana ${since} a ${until} contra ${pSince} a ${pUntil}: ${JSON.stringify(data)}
Aprendizados: ${JSON.stringify(learnings.map((l) => l.text))}
Explique o que mudou e POR QUÊ, apontando os anúncios responsáveis. Se houver uma ação clara, sugira UMA.
Responda só JSON: {"headline":"frase curta com o número principal","text":"2 a 4 frases","suggestion":null | {"type":"pause_ad","ad_id","title","rationale","expected"} | {"type":"set_budget","object_type":"campaign","object_id","amount","title","rationale","expected"}}` }], 1500));
      headline = String(j.headline || headline); text = String(j.text || text);
      const s = j.suggestion as Json | null;
      if (s && ((s.type === "pause_ad" && adBy.has(String(s.ad_id))) || (s.type === "set_budget" && num(s.amount) >= 10))) suggestion = s;
      byAi = true;
    } catch (e) { console.error("IA explicar:", e); }
  }
  const { data: row, error } = await sb.from("metric_explanations").insert({ client_id: clientId, since, until, data, headline, text, suggestion, by_ai: byAi }).select("*").single();
  if (error) throw new Error(error.message);
  return row;
}

async function suggest(sb: SupabaseClient, explanationId: string) {
  const { data: e } = await sb.from("metric_explanations").select("*").eq("id", explanationId).single();
  if (!e?.suggestion) throw new Error("Esta explicação não tem sugestão.");
  const s = e.suggestion as Json;
  const { data, error } = await sb.from("decisions").insert({
    client_id: e.client_id, source: "gestor", agent: "Gestor IA", title: String(s.title), rationale: String(s.rationale ?? ""),
    action: s.type === "pause_ad" ? { type: "pause_ad", ad_id: s.ad_id, ad_name: s.ad_name, thumb: s.thumb }
      : { type: "set_budget", object_type: s.object_type ?? "campaign", object_id: s.object_id, amount: s.amount },
    evidence: { explanation_id: e.id, since: e.since, until: e.until },
    expected: { metric: "cost", direction: "down", text: String(s.expected ?? ""), window_days: s.type === "set_budget" ? 4 : 3 },
  }).select("id").single();
  if (error) throw new Error(error.message);
  return data;
}

// ---------------- financeiro ----------------
const isPrepaid = (a: Json) => /^Saldo dispon/i.test(String(a.funding_display ?? ""));

async function financeDaily(sb: SupabaseClient) {
  const { data: accs } = await sb.from("ad_accounts").select("id, name, client_id, funding_display, prepaid_balance, last_topup_amount, account_status, clients!inner(active, name)").eq("clients.active", true);
  const since = brDate(-7), until = brDate(0), since30 = brDate(-30);
  const ids = (accs ?? []).map((a) => a.id as string);
  const rows = ids.length ? await selectAll<Json>((f) => sb.from("insights_daily").select("object_id, date, spend").eq("level", "account").in("object_id", ids).gte("date", since30).lte("date", until).gt("spend", 0).range(f, f + 999)) : [];
  const spend = new Map<string, number>();            // 7 dias
  const active30 = new Map<string, { spend: number; days: number }>();  // dias com gasto nos últimos 30
  for (const r of rows) {
    const id = r.object_id as string;
    if (String(r.date) >= since && String(r.date) < until) spend.set(id, (spend.get(id) ?? 0) + num(r.spend));
    const e = active30.get(id) ?? { spend: 0, days: 0 }; e.spend += num(r.spend); e.days++; active30.set(id, e);
  }
  const { data: camps } = ids.length ? await sb.from("campaigns").select("ad_account_id").in("ad_account_id", ids).eq("status", "ACTIVE") : { data: [] };
  const live = new Set((camps ?? []).map((c) => c.ad_account_id as string));
  await expireRequests(sb);
  const { data: openReqs } = await sb.from("payment_requests").select("ad_account_id").in("status", ["aguardando_pix", "pix_gerado", "erro"]);
  const open = new Set((openReqs ?? []).map((r) => r.ad_account_id as string));
  let requested = 0;
  const summary: Json[] = [];
  for (const a of accs ?? []) {
    const avg = (spend.get(a.id as string) ?? 0) / 7;
    let status = "ok", daysLeft: number | null = null;
    const bal = num(a.prepaid_balance);
    if (!isPrepaid(a)) status = "pos_pago";
    else {
      daysLeft = avg > 0 ? Math.round((bal / avg) * 10) / 10 : null;
      // sem saldo só conta se a conta gastou nos últimos 30 dias (cliente parado há mais tempo não recebe cobrança)
      if (bal <= 1) status = live.has(a.id as string) && active30.has(a.id as string) ? "sem_saldo" : "parado";
      else if (daysLeft !== null && daysLeft <= 3) status = "recarregar";
      else if (daysLeft !== null && daysLeft <= 6) status = "atencao";
    }
    await sb.from("ad_accounts").update({ avg_daily_spend: Math.round(avg * 100) / 100, days_left: daysLeft, finance_status: status, finance_checked_at: nowIso() }).eq("id", a.id);
    if ((status === "sem_saldo" || status === "recarregar") && !open.has(a.id as string)) {
      const act = active30.get(a.id as string);
      const pace = avg > 0 ? avg : act ? act.spend / act.days : 0;   // conta zerada: ritmo dos dias em que gastou
      try { await financeRequest(sb, a.id as string, null, "Agente financeiro", { avg: pace, daysLeft, bal, status }); requested++; } catch (e) { console.error("pedido", a.id, e); }
    }
    summary.push({ id: a.id, status, days_left: daysLeft });
  }
  return { checked: (accs ?? []).length, requested, summary };
}

async function financeRequest(sb: SupabaseClient, accountId: string, amount: number | null, who: string, info?: { avg: number; daysLeft: number | null; bal: number; status: string }) {
  const { data: a } = await sb.from("ad_accounts").select("id, client_id, prepaid_balance, last_topup_amount, avg_daily_spend, days_left").eq("id", accountId).single();
  if (!a) throw new Error("Conta não encontrada.");
  const avg = info?.avg ?? num(a.avg_daily_spend);
  const last = num(a.last_topup_amount);
  const value = amount ?? (last || Math.max(50, Math.ceil((avg * 7) / 50) * 50));
  const bal = info?.bal ?? num(a.prepaid_balance);
  const how = amount ? "" : last ? " Valor do último depósito pago." : ` Sem histórico de recarga no sistema: estimativa para 7 dias (${money(avg)}/dia); o valor final sai do último depósito pago no histórico do Meta.`;
  const reason = amount ? `Pedido manual de ${who}.`
    : info?.status === "sem_saldo" ? `Conta sem saldo (${money(bal)}) com campanha ativa.${how}`
    : `Saldo de ${money(bal)} dura ~${info?.daysLeft ?? "?"} dias no ritmo de ${money(avg)}/dia.${how}`;
  const { data, error } = await sb.from("payment_requests").insert({
    client_id: a.client_id, ad_account_id: accountId, amount: value, reason, balance_at: bal,
    daily_spend: Math.round(avg * 100) / 100, days_left: info?.daysLeft ?? a.days_left, created_by: who,
  }).select("*").single();
  if (error) throw new Error(error.code === "23505" ? "Já existe um pedido de recarga aberto para esta conta." : error.message);
  return data;
}

async function expireRequests(sb: SupabaseClient) {
  await sb.from("payment_requests").update({ status: "expirado" }).eq("status", "pix_gerado").lt("pix_expires_at", nowIso());
}

async function financePayments(sb: SupabaseClient) {
  await expireRequests(sb);
  const { data: reqs } = await sb.from("payment_requests").select("id, ad_account_id, amount, balance_at, created_at").in("status", ["aguardando_pix", "pix_gerado", "expirado"])
    .gte("created_at", new Date(Date.now() - 10 * 86400_000).toISOString());
  let paid = 0;
  for (const r of reqs ?? []) {
    const { data: a } = await sb.from("ad_accounts").select("prepaid_balance, balance_updated_at").eq("id", r.ad_account_id).single();
    // saldo subiu pelo menos metade do valor do Pix desde o pedido → pago
    if (a && num(a.prepaid_balance) >= num(r.balance_at) + 0.5 * num(r.amount)) {
      await sb.from("payment_requests").update({ status: "pago", paid_at: nowIso() }).eq("id", r.id);
      paid++;
    }
  }
  return { checked: (reqs ?? []).length, paid };
}

// ---------------- orquestrador ----------------

// ---------------- comandos diretos (funcionam com ou sem IA) ----------------
const norm = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function parseAmount(msg: string): number | null {
  const m = msg.match(/r\$\s*([\d.]+(?:,\d{1,2})?)/i) ?? msg.match(/(\d[\d.]*(?:,\d{1,2})?)\s*(?:reais|real)\b/i) ?? msg.match(/\b(\d{2,6}(?:,\d{1,2})?)\b/);
  if (!m) return null;
  const v = Number(m[1].replace(/\./g, "").replace(",", "."));
  return v > 0 ? v : null;
}
async function findClient(sb: SupabaseClient, msg: string) {
  const { data } = await sb.from("clients").select("id, name, active");
  const t = norm(msg);
  const scored = (data ?? []).map((c) => {
    const words = norm(String(c.name)).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !["dos", "das", "de", "do", "da"].includes(w));
    const hit = words.filter((w) => t.includes(w)).length;
    return { c, score: words.length ? hit / words.length + (hit ? hit * 0.01 : 0) : 0 };
  }).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].c : null;
}
async function tryCommand(sb: SupabaseClient, message: string, clientId: string | null, who: string): Promise<{ reply: string; steps: Json[] } | null> {
  const t = norm(message);
  // último depósito do cliente (o que ele colocou na conta), não a cobrança do Meta
  if (/deposit|depositou|ultimo pix pago|ultima recarga|quanto (o cliente )?(colocou|pagou)/.test(t) && !/\b(gera|gere|gerar|crie|criar|faz|faca|manda)\b/.test(t)) {
    const c1 = (await findClient(sb, message)) ?? (clientId ? (await sb.from("clients").select("id, name, active").eq("id", clientId).single()).data : null);
    const fmt = (d: string) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
    if (c1) {
      const { data: deps } = await sb.from("deposits").select("amount, method, deposited_at, ad_account_id").eq("client_id", c1.id).order("deposited_at", { ascending: false }).limit(5);
      if (!deps?.length) return { reply: `Não encontrei depósito de ${c1.name} nos últimos 120 dias no Meta.`, steps: [{ agent: "Financeiro", did: "Li os depósitos da conta (eventos \"Quantia adicionada ao saldo\")" }] };
      const [l, ...rest] = deps;
      return { reply: `Último depósito de ${c1.name}: ${money(num(l.amount))}${l.method ? ` via ${l.method}` : ""} em ${fmt(l.deposited_at)}.${rest.length ? ` Antes: ${rest.map((d) => `${money(num(d.amount))} em ${fmt(d.deposited_at)}`).join("; ")}.` : ""} Esse é o valor que eu uso no próximo Pix.`, steps: [{ agent: "Financeiro", did: "Li os depósitos que o cliente fez (não as cobranças do Meta)" }] };
    }
    const { data: deps } = await sb.from("deposits").select("client_id, amount, method, deposited_at").order("deposited_at", { ascending: false }).limit(1000);
    const { data: cl } = await sb.from("clients").select("id, name").eq("active", true);
    const seen = new Map<string, Json>();
    for (const d of deps ?? []) if (d.client_id && !seen.has(d.client_id as string)) seen.set(d.client_id as string, d);
    const lines = (cl ?? []).filter((c) => seen.has(c.id as string)).map((c) => { const d = seen.get(c.id as string)!; return `${c.name} ${money(num(d.amount))} em ${fmt(String(d.deposited_at))}`; });
    return { reply: lines.length ? `Último depósito de cada cliente: ${lines.join("; ")}.` : "Ainda não há depósitos registrados.", steps: [{ agent: "Financeiro", did: `Li os depósitos de ${lines.length} clientes` }] };
  }
  const wantsPix = /\bpix\b|recarga|recarregar|adicionar saldo|colocar saldo|codigo de pagamento|link de pagamento/.test(t);
  if (!wantsPix) return null;
  let client = await findClient(sb, message);
  if (!client && clientId) { const { data } = await sb.from("clients").select("id, name, active").eq("id", clientId).single(); client = data; }
  const amount = parseAmount(client ? message.replace(new RegExp(String(client.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ") : message);
  if (!client) {
    // tenta reconhecer o nome escrito depois de "para/pro cliente"
    const named = message.match(/(?:cliente|para|pro|pra)\s+(?:o\s+cliente\s+|a\s+)?([A-ZÀ-Ú0-9][^,.!?]{2,40})/);
    return { reply: `Não encontrei ${named ? `"${named[1].trim()}"` : "esse cliente"} no Impacto Ads, então não tenho conta de anúncios onde gerar o Pix. Ligue a conta do cliente à BM Impacto e peça um novo levantamento; depois disso eu gero o Pix por aqui.`, steps: [{ agent: "Financeiro", did: "Procurei o cliente no cadastro do Impacto Ads e não achei" }] };
  }
  const { data: accs } = await sb.from("ad_accounts").select("id, name, funding_display, prepaid_balance, avg_daily_spend, days_left, last_topup_amount, last_topup_at").eq("client_id", client.id);
  const acc = (accs ?? []).find((a) => isPrepaid(a)) ?? null;
  if (!acc) return { reply: `${client.name} ${accs?.length ? "tem conta pós-paga (cartão ou boleto), então não usa Pix de recarga." : "ainda não tem conta de anúncios no Impacto Ads."}`, steps: [{ agent: "Financeiro", did: "Conferi a forma de pagamento da conta" }] };
  const value = amount ?? (num(acc.last_topup_amount) || null);
  if (!value) return { reply: `Qual valor do Pix para ${client.name}? Não achei valor na mensagem nem um depósito anterior para usar.`, steps: [] };
  if (value < 10) return { reply: `O Meta não aceita recarga abaixo de R$ 10,00. Qual valor para ${client.name}?`, steps: [] };
  const { data: open } = await sb.from("payment_requests").select("id, status, amount").eq("ad_account_id", acc.id).in("status", ["aguardando_pix", "pix_gerado", "erro"]).maybeSingle();
  const row = { amount: value, status: "aguardando_pix", pix_code: null, pix_expires_at: null, generated_at: null, error: null,
    reason: `Pedido do Filipe no chat: Pix de ${money(value)}.`, balance_at: num(acc.prepaid_balance), daily_spend: acc.avg_daily_spend, days_left: acc.days_left };
  let note = "";
  if (open) {
    await sb.from("payment_requests").update(row).eq("id", open.id);
    note = open.status === "pix_gerado" ? ` Havia um Pix de ${money(num(open.amount))} já gerado; troquei pelo novo valor.` : ` Já havia um pedido aberto de ${money(num(open.amount))}; atualizei para o novo valor.`;
  } else {
    const { error } = await sb.from("payment_requests").insert({ ...row, client_id: client.id, ad_account_id: acc.id, created_by: who });
    if (error) throw new Error(error.message);
  }
  const lastDep = amount ? "" : ` Valor do último depósito do cliente${acc.last_topup_at ? ` (${new Date(String(acc.last_topup_at)).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" })})` : ""}.`;
  return { reply: `Pedido de Pix de ${money(value)} criado para ${client.name} (conta ${acc.name ?? acc.id}, saldo atual ${money(num(acc.prepaid_balance))}).${lastDep}${note} O código é gerado no Gerenciador de Anúncios pelo seu Chrome e aparece na aba Financeiro, pronto para copiar.`,
    steps: [{ agent: "Financeiro", did: `Abri o pedido de Pix de ${money(value)} para ${client.name}` }] };
}
async function openThread(sb: SupabaseClient, clientId: string | null, agentKey: string, message: string, threadId: string | null, who: string) {
  let thread = threadId;
  if (!thread) {
    const { data: t, error } = await sb.from("agent_threads").insert({ client_id: clientId, agent: agentKey, title: message.slice(0, 60), created_by: who }).select("id").single();
    if (error) throw new Error(error.message);
    thread = t!.id;
  } else await sb.from("agent_threads").update({ updated_at: nowIso() }).eq("id", thread);
  await sb.from("agent_messages").insert({ thread_id: thread, role: "user", content: message });
  return thread as string;
}

const AGENT_NAME: Record<string, string> = { theo: "Orquestrador", nina: "Gestor IA", caio: "Financeiro" };
async function orchestrate(sb: SupabaseClient, clientId: string | null, message: string, threadId: string | null, who: string, agentKey = "theo") {
  if (!AGENT_NAME[agentKey]) agentKey = "theo";
  const cmd = await tryCommand(sb, message, clientId, who);
  if (cmd) {
    const thread = await openThread(sb, clientId, agentKey, message, threadId, who);
    const { data: msg } = await sb.from("agent_messages").insert({ thread_id: thread, role: "agent", agent: "Financeiro", content: cmd.reply, steps: cmd.steps }).select("*").single();
    return { thread_id: thread, message: msg, bundle_id: null, by_ai: false };
  }
  if (!clientId) return chatAll(sb, message, threadId, who, agentKey);
  const ctx = await clientContext(sb, clientId);
  let thread = threadId;
  if (!thread) {
    const { data: t, error } = await sb.from("agent_threads").insert({ client_id: clientId, agent: agentKey, title: message.slice(0, 60), created_by: who }).select("id").single();
    if (error) throw new Error(error.message);
    thread = t!.id;
  } else await sb.from("agent_threads").update({ updated_at: nowIso() }).eq("id", thread);
  await sb.from("agent_messages").insert({ thread_id: thread, role: "user", content: message });

  const week = mondayOf(brDate(0));
  const { data: assets } = await sb.from("creative_assets").select("id, name, kind, thumbnail_url, caption, notes, used_at, ai_review").eq("client_id", clientId).eq("week_of", week).eq("removed", false);
  const since = brDate(-14), until = brDate(-1);
  const { ads, byAd } = await statsByAd(sb, ctx.accIds, since, until);
  const totalsRaw = [...byAd.values()].reduce((t: Record<string, number>, e) => { for (const k in e as Record<string, number>) t[k] = (t[k] ?? 0) + num((e as Json)[k]); return t; }, {} as Record<string, number>);
  const kind = kindOf(ctx.client.objective as string, totalsRaw);
  const K = KIND[kind];
  const { data: camps } = ctx.accIds.length ? await sb.from("campaigns").select("id, name, effective_status, daily_budget").in("ad_account_id", ctx.accIds).eq("effective_status", "ACTIVE") : { data: [] };
  const active = ads.filter((a) => a.effective_status === "ACTIVE");
  const adTable = active.map((a) => ({ ad_id: a.id, nome: a.name, ...((s) => ({ gasto: Math.round(s.spend), resultados: s.res, custo: cpr(s) ? Math.round(cpr(s)! * 100) / 100 : null }))(toAgg(byAd.get(a.id), kind)) })).sort((a, b) => b.gasto - a.gasto).slice(0, 15);
  const acc = ctx.accs[0] ?? {};
  const { data: history } = await sb.from("agent_messages").select("role, content").eq("thread_id", thread).order("created_at").limit(20);

  let reply = "", steps: Json[] = [], plan: Json | null = null, byAi = false;
  if (ANTHROPIC_KEY) {
    try {
      const learnings = await learningsOf(sb, clientId);
      const j = parseJson(await claude(`${AI_RULES}
${agentKey === "nina" ? `Você é o GESTOR DE TRÁFEGO da conta (o agente "Filipe"). Responda sobre campanhas, anúncios, criativos, custo e verba. Itens permitidos: launch_creative, pause_ad, set_budget, note.` : agentKey === "caio" ? `Você é o FINANCEIRO da conta (o agente "Caio"). Responda sobre saldo, ritmo de gasto, dias restantes e recargas. Itens permitidos: finance_topup, client_message (cobrança), note.` : `Você é o ORQUESTRADOR da conta. Divide o pedido entre os agentes: "Gestor IA" (campanhas, verba, pausas), "Criativos" (criativos da semana), "Atendimento" (mensagem ao cliente no WhatsApp), "Financeiro" (saldo e recarga).`}
Nada é executado sem aprovação: você monta um pacote com itens para o Filipe aprovar.`, [{ type: "text", text: `Cliente: ${ctx.client.name}. Objetivo: ${K.many}. Meta: ${ctx.target ? money(ctx.target) : "sem meta"}. Verba mensal: ${ctx.client.monthly_budget ? money(num(ctx.client.monthly_budget)) : "não definida"}.
Campanhas ativas: ${JSON.stringify((camps ?? []).map((c) => ({ campaign_id: c.id, nome: c.name, verba_dia: c.daily_budget })))}
Anúncios ativos (14 dias): ${JSON.stringify(adTable)}
Criativos da semana: ${JSON.stringify((assets ?? []).map((a) => ({ asset_id: a.id, nome: a.name, no_ar: !!a.used_at, leitura: a.ai_review })))}
Financeiro: conta ${acc.id ?? "—"}, saldo ${acc.prepaid_balance != null ? money(num(acc.prepaid_balance)) : "pós-pago"}, ${acc.days_left != null ? `${acc.days_left} dias restantes` : ""}, última recarga ${acc.last_topup_amount ? money(num(acc.last_topup_amount)) : "—"}.
Aprendizados: ${JSON.stringify(learnings.map((l) => l.text))}
Conversa até aqui: ${JSON.stringify(history)}

Pedido: "${message}"

Responda só JSON: {"reply":"resposta curta ao Filipe","steps":[{"agent","did"}],
"bundle": null | {"title","summary","items":[ item ]}}
Itens possíveis: {"type":"launch_creative","asset_id","title","rationale","expected"} · {"type":"pause_ad","ad_id","title","rationale","expected"} ·
{"type":"set_budget","object_type":"campaign","object_id","amount","title","rationale","expected"} · {"type":"client_message","text","title"} ·
{"type":"finance_topup","ad_account_id","amount","title","rationale"} · {"type":"note","title","rationale"}.
Use só IDs que aparecem nos dados. Se o pedido for só uma pergunta, responda sem pacote.` }], 4000));
      reply = String(j.reply ?? ""); steps = (j.steps as Json[]) ?? []; plan = (j.bundle as Json) ?? null; byAi = true;
    } catch (e) { reply = `Não consegui planejar com a IA (${e instanceof Error ? e.message : e}). Montei o pacote com as regras do sistema.`; }
  }
  if (!byAi && agentKey === "caio") {
    const items: Json[] = [];
    const lines = ctx.accs.map((a) => isPrepaid(a) ? `${a.name ?? a.id}: saldo ${money(num(a.prepaid_balance))}${a.days_left != null ? `, ${a.days_left} dia(s) no ritmo atual` : ""}${a.avg_daily_spend ? ` (gasto médio ${money(num(a.avg_daily_spend))}/dia)` : ""}` : `${a.name ?? a.id}: conta pós-paga`);
    const { data: reqs } = await sb.from("payment_requests").select("amount, status, pix_code").eq("client_id", clientId).in("status", ["aguardando_pix", "pix_gerado", "erro"]);
    if (acc.id && isPrepaid(acc) && (acc.finance_status === "sem_saldo" || acc.finance_status === "recarregar") && !(reqs ?? []).length)
      items.push({ type: "finance_topup", ad_account_id: acc.id, amount: num(acc.last_topup_amount) || null, title: `Recarga de ${acc.last_topup_amount ? money(num(acc.last_topup_amount)) : "saldo"}`, rationale: `Saldo ${money(num(acc.prepaid_balance))}, ${acc.days_left ?? "?"} dias restantes.` });
    reply = `${lines.join(". ")}.${(reqs ?? []).length ? ` Já existe pedido de recarga aberto (${(reqs ?? []).map((r) => `${money(num(r.amount))}, ${r.status === "pix_gerado" ? "Pix gerado, aguardando pagamento" : r.status === "erro" ? "com erro" : "aguardando o Pix"}`).join("; ")}).` : items.length ? " Montei o pedido de recarga para você aprovar." : " Nenhuma recarga necessária agora."}`;
    steps.push({ agent: "Financeiro", did: "Conferi saldo, ritmo de gasto e pedidos de recarga" });
    if (items.length) plan = { title: `Recarga — ${ctx.client.name}`, summary: "", items };
    byAi = true; // resposta pronta, não cai no plano do orquestrador
  }
  if (!byAi && agentKey === "nina") {
    const items: Json[] = [];
    const exp = await explain(sb, clientId, 7, false);
    reply = `${exp.headline}. ${exp.text}`;
    steps.push({ agent: "Gestor IA", did: "Comparei os últimos 7 dias com a semana anterior" });
    if (exp.suggestion) items.push(exp.suggestion as Json);
    for (const a of (assets ?? []).filter((x) => !x.used_at)) items.push({ type: "launch_creative", asset_id: a.id, title: `Subir o criativo "${a.name}"`, rationale: `Criativo da semana ainda fora do ar.`, expected: `${K.many} a custo próximo da média em 3 dias` });
    if (items.length) plan = { title: `Ajustes de tráfego — ${ctx.client.name}`, summary: exp.headline, items };
    byAi = true;
  }
  if (!byAi) {
    // sem IA: o orquestrador junta o que cada agente já sabe fazer sozinho
    const items: Json[] = [];
    const exp = await explain(sb, clientId, 7, false);
    steps.push({ agent: "Gestor IA", did: `${exp.headline}. ${exp.text}` });
    if (exp.suggestion) items.push(exp.suggestion as Json);
    for (const a of (assets ?? []).filter((x) => !x.used_at)) items.push({ type: "launch_creative", asset_id: a.id, title: `Subir o criativo "${a.name}"`, rationale: `Criativo da semana ainda fora do ar; entra no conjunto com o melhor ${K.cost}.`, expected: `${K.many} a custo próximo da média em 3 dias` });
    steps.push({ agent: "Criativos", did: assets?.length ? `${assets.length} criativo(s) na semana, ${(assets ?? []).filter((x) => !x.used_at).length} fora do ar` : "Nenhum criativo enviado nesta semana" });
    if (acc.id && isPrepaid(acc) && (acc.finance_status === "sem_saldo" || acc.finance_status === "recarregar")) {
      items.push({ type: "finance_topup", ad_account_id: acc.id, amount: num(acc.last_topup_amount) || null, title: `Recarga de ${acc.last_topup_amount ? money(num(acc.last_topup_amount)) : "saldo"}`, rationale: `Saldo ${money(num(acc.prepaid_balance))}, ${acc.days_left ?? "?"} dias restantes.` });
      steps.push({ agent: "Financeiro", did: `Saldo baixo: pedido de recarga no pacote` });
    } else steps.push({ agent: "Financeiro", did: acc.prepaid_balance != null ? `Saldo ${money(num(acc.prepaid_balance))}, sem recarga necessária` : "Conta pós-paga" });
    items.push({ type: "client_message", title: "Mensagem para o cliente", text: `Oi! Passando o resumo da semana: ${exp.headline.toLowerCase()}. ${items.some((i) => i.type === "launch_creative") ? "Estamos subindo criativos novos para manter o ritmo. " : ""}Qualquer dúvida, estou por aqui.` });
    steps.push({ agent: "Atendimento", did: "Mensagem de resumo escrita" });
    if (!reply) reply = "IA desligada: montei o pacote com as regras do sistema (Gestor, Criativos, Financeiro e Atendimento).";
    plan = { title: `Plano da semana — ${ctx.client.name}`, summary: exp.headline, items };
  }

  let bundleId: string | null = null;
  const valid = new Set([...active.map((a) => a.id), ...(assets ?? []).map((a) => a.id), ...(camps ?? []).map((c) => c.id as string), ...ctx.accIds]);
  const items = ((plan?.items as Json[]) ?? []).filter((i) => {
    if (i.type === "launch_creative") return valid.has(String(i.asset_id));
    if (i.type === "pause_ad") return valid.has(String(i.ad_id));
    if (i.type === "set_budget") return valid.has(String(i.object_id)) && num(i.amount) >= 10;
    if (i.type === "finance_topup") return valid.has(String(i.ad_account_id));
    return i.type === "client_message" || i.type === "note";
  });
  if (plan && items.length) {
    const { data: b, error } = await sb.from("approval_bundles").insert({ client_id: clientId, thread_id: thread, title: String(plan.title ?? "Pacote"), summary: String(plan.summary ?? "") }).select("id").single();
    if (error) throw new Error(error.message);
    bundleId = b!.id;
    const adBy = new Map(active.map((a) => [a.id, a])), assetBy = new Map((assets ?? []).map((a) => [a.id, a]));
    for (const i of items) {
      const action: Json = { type: i.type };
      if (i.type === "launch_creative") Object.assign(action, { asset_id: i.asset_id, asset_name: assetBy.get(String(i.asset_id))?.name, thumb: assetBy.get(String(i.asset_id))?.thumbnail_url });
      if (i.type === "pause_ad") Object.assign(action, { ad_id: i.ad_id, ad_name: adBy.get(String(i.ad_id))?.name, thumb: adBy.get(String(i.ad_id))?.thumbnail_url });
      if (i.type === "set_budget") Object.assign(action, { object_type: i.object_type ?? "campaign", object_id: i.object_id, amount: num(i.amount) });
      if (i.type === "finance_topup") Object.assign(action, { ad_account_id: i.ad_account_id, amount: num(i.amount) || null });
      if (i.type === "client_message") Object.assign(action, { text: i.text });
      await sb.from("decisions").insert({
        client_id: clientId, source: "orquestrador", agent: i.type === "client_message" ? "Atendimento" : i.type === "finance_topup" ? "Financeiro" : i.type === "launch_creative" ? "Criativos" : "Gestor IA",
        title: String(i.title ?? i.type), rationale: String(i.rationale ?? ""), action, bundle_id: bundleId,
        expected: { metric: "cost", direction: "down", text: String(i.expected ?? ""), window_days: i.type === "set_budget" ? 4 : 3 },
        creative_id: i.type === "launch_creative" ? i.asset_id : null,
      });
    }
  }
  const { data: msg } = await sb.from("agent_messages").insert({ thread_id: thread, role: "agent", agent: AGENT_NAME[agentKey], content: reply || "Pronto.", steps, bundle_id: bundleId }).select("*").single();
  return { thread_id: thread, message: msg, bundle_id: bundleId, by_ai: byAi };
}

// ---------------- carteira inteira (todos os clientes) ----------------
async function portfolio(sb: SupabaseClient) {
  const d7 = brDate(-7), d1 = brDate(-1), p14 = brDate(-14), p8 = brDate(-8);
  const [{ data: clients }, { data: accs }, { data: rows }, { data: dec }, { data: reqs }] = await Promise.all([
    sb.from("clients").select("id, name").eq("active", true),
    sb.from("ad_accounts").select("id, client_id, name, prepaid_balance, funding_display, days_left, finance_status, avg_daily_spend"),
    sb.from("insights_daily").select("ad_account_id, date, spend, conversations, leads, purchases, link_clicks").eq("level", "account").gte("date", p14).lte("date", d1),
    sb.from("decisions").select("client_id, ext_client").eq("status", "esperando"),
    sb.from("payment_requests").select("client_id, amount, status").in("status", ["aguardando_pix", "pix_gerado", "erro"]),
  ]);
  const accBy = new Map<string, Json[]>();
  for (const a of accs ?? []) { const l = accBy.get(a.client_id as string) ?? []; l.push(a); accBy.set(a.client_id as string, l); }
  const out = (clients ?? []).map((c) => {
    const ids = new Set((accBy.get(c.id as string) ?? []).map((a) => a.id as string));
    const sum = (from: string, to: string) => (rows ?? []).filter((r) => ids.has(r.ad_account_id as string) && r.date >= from && r.date <= to)
      .reduce((t, r) => ({ spend: t.spend + num(r.spend), res: t.res + num(r.conversations) + num(r.leads) + num(r.purchases) }), { spend: 0, res: 0 });
    const cur = sum(d7, d1), prev = sum(p14, p8);
    const cpr = cur.res ? cur.spend / cur.res : null, prevCpr = prev.res ? prev.spend / prev.res : null;
    const fin = (accBy.get(c.id as string) ?? []).map((a) => a.finance_status as string).find((f) => f === "sem_saldo" || f === "recarregar" || f === "atencao") ?? null;
    const bal = (accBy.get(c.id as string) ?? []).reduce((t, a) => t + num(a.prepaid_balance), 0);
    return { id: c.id, name: c.name, spend7: Math.round(cur.spend * 100) / 100, spendPrev: Math.round(prev.spend * 100) / 100, results7: cur.res, resultsPrev: prev.res,
      cpr: cpr != null ? Math.round(cpr * 100) / 100 : null, cprPrev: prevCpr != null ? Math.round(prevCpr * 100) / 100 : null,
      cprChange: cpr != null && prevCpr ? Math.round(((cpr - prevCpr) / prevCpr) * 100) : null, finance: fin, balance: Math.round(bal * 100) / 100,
      pending: (dec ?? []).filter((x) => x.client_id === c.id).length, topups: (reqs ?? []).filter((r) => r.client_id === c.id).map((r) => ({ amount: num(r.amount), status: r.status })) };
  }).sort((a, b) => b.spend7 - a.spend7);
  const outside = (dec ?? []).filter((x) => !x.client_id).length;
  return { clients: out, pending_outside: outside, period: { from: d7, to: d1 } };
}

async function chatAll(sb: SupabaseClient, message: string, threadId: string | null, who: string, agentKey: string) {
  let thread = threadId;
  if (!thread) {
    const { data: t, error } = await sb.from("agent_threads").insert({ client_id: null, agent: agentKey, title: message.slice(0, 60), created_by: who }).select("id").single();
    if (error) throw new Error(error.message);
    thread = t!.id;
  } else await sb.from("agent_threads").update({ updated_at: nowIso() }).eq("id", thread);
  await sb.from("agent_messages").insert({ thread_id: thread, role: "user", content: message });
  const p = await portfolio(sb);
  const C = p.clients;
  const total = C.reduce((t, c) => t + c.spend7, 0), totalPrev = C.reduce((t, c) => t + c.spendPrev, 0);
  const res = C.reduce((t, c) => t + c.results7, 0);
  const pend = C.reduce((t, c) => t + c.pending, 0) + p.pending_outside;
  const noBal = C.filter((c) => c.finance === "sem_saldo"), low = C.filter((c) => c.finance === "recarregar" || c.finance === "atencao");
  const worse = C.filter((c) => (c.cprChange ?? 0) >= 15 && c.spend7 >= 30).sort((a, b) => (b.cprChange ?? 0) - (a.cprChange ?? 0)).slice(0, 5);
  const better = C.filter((c) => (c.cprChange ?? 0) <= -15 && c.spend7 >= 30).sort((a, b) => (a.cprChange ?? 0) - (b.cprChange ?? 0)).slice(0, 5);
  const noRes = C.filter((c) => c.spend7 >= 50 && !c.results7).slice(0, 5);
  const names = (l: typeof C, f: (c: (typeof C)[number]) => string) => l.map(f).join("; ");
  let reply = "", byAi = false;
  if (ANTHROPIC_KEY) {
    try {
      const role = agentKey === "nina" ? "o GESTOR DE TRÁFEGO (agente Filipe)" : agentKey === "caio" ? "o FINANCEIRO (agente Caio)" : "o ORQUESTRADOR (agente Theo)";
      const j = parseJson(await claude(`${AI_RULES}\nVocê é ${role} e está olhando a CARTEIRA INTEIRA de clientes da Impacto.`, [{ type: "text", text: `Dados dos últimos 7 dias (${p.period.from} a ${p.period.to}) contra os 7 anteriores, por cliente: ${JSON.stringify(C)}\nDecisões esperando no painel: ${pend}.\n\nPergunta do Filipe: "${message}"\n\nResponda só JSON: {"reply":"resposta direta, com nomes de clientes e números"}` }], 2000));
      reply = String(j.reply ?? ""); byAi = !!reply;
    } catch { /* cai nas regras */ }
  }
  const asksSummary = /resumo|carteira|como est|semana|atencao|piora|melhora|custo|saldo|recarga|sem resultado|gastando|visao|panorama|todos/.test(norm(message));
  if (!byAi && !asksSummary) {
    reply = `Sem a IA ligada eu ainda não entendo pedidos livres. Por aqui eu já consigo: gerar Pix ("gera um Pix de R$ 250 para a Dotto"), resumir a carteira ("resumo da semana"), apontar quem piorou o custo e quem está sem saldo. Para eu responder qualquer pedido, coloque a ANTHROPIC_API_KEY nos Secrets do Supabase.`;
    byAi = true;
  }
  if (!byAi) {
    const head = `Carteira com ${C.length} clientes ativos: ${money(total)} investidos nos últimos 7 dias (${totalPrev ? `${total >= totalPrev ? "+" : ""}${Math.round(((total - totalPrev) / totalPrev) * 100)}%` : "sem base"} contra a semana anterior) e ${res} resultados.`;
    if (agentKey === "caio") reply = `${noBal.length ? `Sem saldo: ${names(noBal, (c) => c.name)}.` : "Nenhuma conta sem saldo."} ${low.length ? `Saldo acabando: ${names(low, (c) => `${c.name} (${money(c.balance)})`)}.` : ""} ${C.filter((c) => c.topups.length).length ? `Recargas em aberto: ${names(C.filter((c) => c.topups.length), (c) => `${c.name} ${c.topups.map((t) => `${money(t.amount)}${t.status === "pix_gerado" ? " com Pix gerado" : ""}`).join(", ")}`)}.` : ""}`.replace(/\s+/g, " ").trim();
    else if (agentKey === "nina") reply = `${head} ${worse.length ? `Custo por resultado subiu em: ${names(worse, (c) => `${c.name} (+${c.cprChange}%, ${money(c.cpr ?? 0)})`)}.` : "Nenhum cliente com alta forte de custo."} ${better.length ? `Melhoraram: ${names(better, (c) => `${c.name} (${c.cprChange}%)`)}.` : ""} ${noRes.length ? `Gastando sem resultado registrado: ${names(noRes, (c) => `${c.name} (${money(c.spend7)})`)}.` : ""}`.replace(/\s+/g, " ").trim();
    else reply = `${head} ${pend} decisão(ões) esperando no painel. ${noBal.length ? `Sem saldo: ${names(noBal, (c) => c.name)}.` : ""} ${worse.length ? `Atenção ao custo em ${names(worse.slice(0, 3), (c) => `${c.name} (+${c.cprChange}%)`)}.` : ""}`.replace(/\s+/g, " ").trim();
    if (!ANTHROPIC_KEY) reply += " (IA desligada: resposta pelas regras do sistema.)";
  }
  const steps = [{ agent: AGENT_NAME[agentKey], did: `Li os números de ${C.length} clientes (últimos 7 dias contra os 7 anteriores), saldos e decisões abertas` }];
  const { data: msg } = await sb.from("agent_messages").insert({ thread_id: thread, role: "agent", agent: AGENT_NAME[agentKey], content: reply, steps }).select("*").single();
  return { thread_id: thread, message: msg, bundle_id: null, by_ai: byAi };
}

// ---------------- handler ----------------
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, content-type, x-client-info, apikey",
  "access-control-allow-methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const sb = createClient(SB_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let who = "agentes";
  const cronHeader = req.headers.get("x-cron-secret");
  const { data: cronOk } = cronHeader ? await sb.rpc("check_cron_secret", { s: cronHeader }) : { data: false };
  if (!cronOk) {
    const jwt = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const { data } = jwt ? await sb.auth.getUser(jwt) : { data: { user: null } };
    if (!data.user) return reply({ error: "não autorizado" }, 401);
    const { data: member } = await sb.from("team_members").select("email").eq("email", (data.user.email ?? "").toLowerCase()).maybeSingle();
    if (!member) return reply({ error: "Este e-mail não faz parte da equipe Impacto" }, 403);
    who = data.user.email ?? data.user.id;
  }
  const body = (req.method === "POST" ? await req.json().catch(() => ({})) : {}) as Json;
  try {
    switch (body.action) {
      case "status": return reply({ ai: !!ANTHROPIC_KEY, model: AI_MODEL });
      case "creatives_review": return reply(await creativesReview(sb, String(body.client_id), body.week_of as string | undefined, who));
      case "decide": { const r = await decide(sb, String(body.id), String(body.decision), who); return reply(r, r.ok ? 200 : 502); }
      case "measure": return reply(await measure(sb));
      case "explain": return reply(await explain(sb, String(body.client_id), num(body.days) || 7));
      case "explain_all": {
        const { data: cs } = await sb.from("clients").select("id").eq("active", true);
        let n = 0;
        for (const c of cs ?? []) { try { const e = await explain(sb, c.id, 7); if (num((e.data as { totals: { now: Agg } }).totals.now.spend) > 0) n++; } catch (e) { console.error("explicar", c.id, e); } }
        return reply({ explained: n });
      }
      case "suggest": return reply(await suggest(sb, String(body.explanation_id)));
      case "orchestrate": {
        if (!String(body.message ?? "").trim()) return reply({ error: "Escreva o pedido." }, 400);
        return reply(await orchestrate(sb, body.client_id ? String(body.client_id) : null, String(body.message), (body.thread_id as string) ?? null, who, String(body.agent ?? "theo")));
      }
      case "portfolio": return reply(await portfolio(sb));
      case "bundle_decide": {
        let q = sb.from("decisions").select("id").eq("bundle_id", body.bundle_id).eq("status", "esperando");
        if (Array.isArray(body.ids) && body.ids.length) q = q.in("id", body.ids as string[]);
        const { data: items } = await q;
        const out = [];
        for (const i of items ?? []) out.push({ id: i.id, ...(await decide(sb, i.id, String(body.decision), who)) });
        return reply({ ok: out.every((o) => o.ok), items: out });
      }
      case "finance_daily": return reply(await financeDaily(sb));
      case "finance_payments": return reply(await financePayments(sb));
      case "finance_request": return reply(await financeRequest(sb, String(body.ad_account_id), num(body.amount) || null, who));
      case "finance_cancel": {
        await sb.from("payment_requests").update({ status: "cancelado" }).eq("id", body.id).in("status", ["aguardando_pix", "pix_gerado", "erro"]);
        return reply({ ok: true });
      }
      default: return reply({ error: "ação desconhecida" }, 400);
    }
  } catch (e) {
    return reply({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
