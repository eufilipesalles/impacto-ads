// Impacto Ads — comandos diretos do chat dos agentes (funcionam com ou sem IA).
// POST { message, client_id? } com x-cron-secret → { reply, steps } ou { none: true } quando não é um comando conhecido.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

type Json = Record<string, unknown>;
type Out = { reply: string; steps: Json[] };
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const money = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
const int = (v: number) => new Intl.NumberFormat("pt-BR").format(Math.round(v));
const norm = (v: string) => v.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const isPrepaid = (a: Json) => /^Saldo dispon/i.test(String(a.funding_display ?? ""));
const dia = (d: string) => new Date(d.length === 10 ? d + "T12:00:00-03:00" : d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
const brDay = (d: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

function parseAmount(msg: string): number | null {
  const m = msg.match(/r\$\s*([\d.]+(?:,\d{1,2})?)/i) ?? msg.match(/(\d[\d.]*(?:,\d{1,2})?)\s*(?:reais|real)\b/i);
  if (!m) return null;
  const v = Number(m[1].replace(/\./g, "").replace(",", "."));
  return v > 0 ? v : null;
}
async function findClient(sb: SupabaseClient, msg: string) {
  const { data } = await sb.from("clients").select("id, name, active");
  const t = norm(msg);
  const scored = (data ?? []).map((c) => {
    const words = norm(String(c.name)).replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !["dos", "das", "de", "do", "da"].includes(w));
    const hit = words.filter((w) => new RegExp(`\\b${w}\\b`).test(t)).length;
    return { c, score: words.length ? hit / words.length + hit * 0.01 : 0 };
  }).filter((x) => x.score >= 0.5).sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].c : null;
}

// ---------- contas sem saldo ----------
async function zeroAccounts(sb: SupabaseClient) {
  const { data } = await sb.from("ad_accounts").select("id, name, client_id, funding_display, prepaid_balance, avg_daily_spend, days_left, finance_status, last_topup_amount, last_topup_at, last_deposit_method, clients!inner(name, active)")
    .eq("clients.active", true).in("finance_status", ["sem_saldo", "recarregar"]);
  return (data ?? []).filter((a) => isPrepaid(a)).map((a) => ({ ...a, client_name: (a.clients as unknown as { name: string }).name }))
    .sort((a, b) => num(a.prepaid_balance) - num(b.prepaid_balance));
}

async function upsertPix(sb: SupabaseClient, a: Json, value: number, reason: string, who: string) {
  const { data: open } = await sb.from("payment_requests").select("id, status, amount").eq("ad_account_id", a.id).in("status", ["aguardando_pix", "pix_gerado", "erro"]).maybeSingle();
  if (open?.status === "pix_gerado" && Math.abs(num(open.amount) - value) < 0.01) return "já tinha Pix gerado";
  const row = { amount: value, status: "aguardando_pix", pix_code: null, pix_expires_at: null, generated_at: null, error: null, reason,
    balance_at: num(a.prepaid_balance), daily_spend: a.avg_daily_spend, days_left: a.days_left };
  if (open) { await sb.from("payment_requests").update(row).eq("id", open.id); return open.status === "pix_gerado" ? "Pix antigo trocado pelo novo valor" : "pedido atualizado"; }
  const { error } = await sb.from("payment_requests").insert({ ...row, client_id: a.client_id, ad_account_id: a.id, created_by: who });
  if (error) throw new Error(error.message);
  return "pedido criado";
}

// ---------- relatório do último depósito até a conta zerar ----------
async function cycleReport(sb: SupabaseClient, accs: Json[]) {
  const lines: string[] = [];
  let totSpend = 0, totRes = 0;
  for (const a of accs) {
    const { data: dep } = await sb.from("deposits").select("amount, deposited_at, method").eq("ad_account_id", a.id).order("deposited_at", { ascending: false }).limit(1).maybeSingle();
    if (!dep) { lines.push(`• ${a.client_name}: sem depósito registrado nos últimos 120 dias.`); continue; }
    const from = brDay(String(dep.deposited_at));
    const { data: rows } = await sb.from("insights_daily").select("date, spend, impressions, link_clicks, conversations, leads, purchases")
      .eq("level", "account").eq("ad_account_id", a.id).gte("date", from).order("date");
    const withSpend = (rows ?? []).filter((r) => num(r.spend) > 0);
    const until = withSpend.length ? String(withSpend[withSpend.length - 1].date) : from;
    const s = (rows ?? []).filter((r) => r.date <= until).reduce((t, r) => ({
      spend: t.spend + num(r.spend), imp: t.imp + num(r.impressions), clicks: t.clicks + num(r.link_clicks),
      conv: t.conv + num(r.conversations), leads: t.leads + num(r.leads), buys: t.buys + num(r.purchases),
    }), { spend: 0, imp: 0, clicks: 0, conv: 0, leads: 0, buys: 0 });
    const days = Math.max(1, Math.round((new Date(until + "T12:00:00").getTime() - new Date(from + "T12:00:00").getTime()) / 86400000) + 1);
    const res = s.conv + s.leads + s.buys;
    totSpend += s.spend; totRes += res;
    const what = [s.conv ? `${int(s.conv)} conversas` : "", s.leads ? `${int(s.leads)} leads` : "", s.buys ? `${int(s.buys)} compras` : "", !res && s.clicks ? `${int(s.clicks)} cliques` : ""].filter(Boolean).join(", ");
    lines.push(`• ${a.client_name}: depósito de ${money(num(dep.amount))} em ${dia(String(dep.deposited_at))}, durou ${days} dia${days > 1 ? "s" : ""} (até ${dia(until)}). Investido ${money(s.spend)}, ${int(s.imp)} impressões${what ? `, ${what}` : ""}${res ? `, custo por resultado ${money(s.spend / res)}` : ""}.`);
  }
  return { lines, totSpend, totRes };
}

async function run(sb: SupabaseClient, message: string, clientId: string | null, who: string): Promise<Out | null> {
  const t = norm(message);
  const wantsPix = /\bpix\b|recarga|recarregar|adicionar saldo|colocar saldo|codigo de pagamento|link de pagamento/.test(t);
  const wantsReport = /relatorio|desempenho|performance|resultado/.test(t);
  const allZero = /(todas?|todos?)\b.*(sem saldo|zerad|sem credito)|(sem saldo|zerad).*(todas?|todos?)\b|contas? (que estao |)sem saldo/.test(t);
  const asksDeposit = /deposit|depositou|ultima recarga paga|ultimo pix pago/.test(t);
  const generate = /\b(gera|gere|gerar|crie|criar|faz|faca|fazer|manda|mande|emite|emita)\b/.test(t);

  // 1) todas as contas sem saldo: Pix pelo último depósito e/ou relatório do ciclo
  if (allZero && (wantsPix || wantsReport)) {
    const accs = await zeroAccounts(sb);
    if (!accs.length) return { reply: "Nenhuma conta pré-paga está sem saldo agora.", steps: [{ agent: "Financeiro", did: "Conferi o saldo de todas as contas" }] };
    const parts: string[] = []; const steps: Json[] = [];
    if (wantsPix) {
      const done: string[] = [], skip: string[] = [];
      for (const a of accs) {
        const v = num(a.last_topup_amount);
        if (v < 10) { skip.push(`${a.client_name} (sem depósito anterior para usar de base)`); continue; }
        const st = await upsertPix(sb, a, v, `Valor do último depósito do cliente${a.last_topup_at ? ` (${dia(String(a.last_topup_at))}${a.last_deposit_method ? `, ${a.last_deposit_method}` : ""})` : ""}.`, who);
        done.push(`${a.client_name} ${money(v)}${st === "já tinha Pix gerado" ? " (já tinha Pix gerado)" : ""}`);
      }
      parts.push(`Pix pelo último depósito de cada cliente, ${done.length} conta${done.length === 1 ? "" : "s"}: ${done.join("; ")}.${skip.length ? ` Fiquei sem valor para: ${skip.join("; ")}.` : ""} Os códigos saem no Gerenciador de Anúncios pelo seu Chrome e aparecem na aba Financeiro.`);
      steps.push({ agent: "Financeiro", did: `Abri ${done.length} pedido(s) de Pix com o valor do último depósito` });
    }
    if (wantsReport) {
      const r = await cycleReport(sb, accs);
      parts.push(`Relatório do último depósito até a conta zerar:\n${r.lines.join("\n")}\nTotal: ${money(r.totSpend)} investidos e ${int(r.totRes)} resultados${r.totRes ? `, custo médio ${money(r.totSpend / r.totRes)}` : ""}.`);
      steps.push({ agent: "Gestor IA", did: `Montei o desempenho de ${accs.length} clientes entre o último depósito e o fim do saldo` });
    }
    return { reply: parts.join("\n\n"), steps };
  }

  // 2) último depósito (o que o cliente colocou na conta, não a cobrança do Meta)
  if (asksDeposit && !generate) {
    const c1 = (await findClient(sb, message)) ?? (clientId ? (await sb.from("clients").select("id, name, active").eq("id", clientId).single()).data : null);
    if (c1) {
      const { data: deps } = await sb.from("deposits").select("amount, method, deposited_at").eq("client_id", c1.id).order("deposited_at", { ascending: false }).limit(5);
      if (!deps?.length) return { reply: `Não encontrei depósito de ${c1.name} nos últimos 120 dias no Meta.`, steps: [] };
      const [l, ...rest] = deps;
      return { reply: `Último depósito de ${c1.name}: ${money(num(l.amount))}${l.method ? ` via ${l.method}` : ""} em ${dia(String(l.deposited_at))}.${rest.length ? ` Antes: ${rest.map((d) => `${money(num(d.amount))} em ${dia(String(d.deposited_at))}`).join("; ")}.` : ""} Esse é o valor que eu uso no próximo Pix.`, steps: [{ agent: "Financeiro", did: "Li os depósitos que o cliente fez (não as cobranças do Meta)" }] };
    }
    const { data: deps } = await sb.from("deposits").select("client_id, amount, deposited_at").order("deposited_at", { ascending: false }).limit(1000);
    const { data: cl } = await sb.from("clients").select("id, name").eq("active", true);
    const seen = new Map<string, Json>();
    for (const d of deps ?? []) if (d.client_id && !seen.has(d.client_id as string)) seen.set(d.client_id as string, d);
    const lines = (cl ?? []).filter((c) => seen.has(c.id as string)).map((c) => { const d = seen.get(c.id as string)!; return `${c.name} ${money(num(d.amount))} em ${dia(String(d.deposited_at))}`; });
    return { reply: lines.length ? `Último depósito de cada cliente: ${lines.join("; ")}.` : "Ainda não há depósitos registrados.", steps: [{ agent: "Financeiro", did: `Li os depósitos de ${lines.length} clientes` }] };
  }

  // 3) relatório de um cliente desde o último depósito
  if (wantsReport && !wantsPix) {
    const c1 = (await findClient(sb, message)) ?? (clientId ? (await sb.from("clients").select("id, name, active").eq("id", clientId).single()).data : null);
    if (c1 && /deposit|saldo|recarga/.test(t)) {
      const { data: accs } = await sb.from("ad_accounts").select("id, name, funding_display, prepaid_balance").eq("client_id", c1.id);
      const r = await cycleReport(sb, (accs ?? []).filter((a) => isPrepaid(a)).map((a) => ({ ...a, client_name: c1.name })));
      return { reply: r.lines.length ? `Desempenho desde o último depósito:\n${r.lines.join("\n")}` : `${c1.name} não tem conta pré-paga no Impacto Ads.`, steps: [{ agent: "Gestor IA", did: "Calculei o desempenho desde o último depósito" }] };
    }
    return null;
  }

  // 4) Pix de um cliente
  if (wantsPix) {
    let client = await findClient(sb, message);
    if (!client && clientId) client = (await sb.from("clients").select("id, name, active").eq("id", clientId).single()).data;
    if (!client) {
      const named = message.match(/(?:cliente|para o|para a|pro|pra)\s+([A-ZÀ-Ú0-9][^,.!?\n]{2,40})/);
      return { reply: `Não encontrei ${named ? `"${named[1].trim()}"` : "o cliente"} no Impacto Ads. Escreva o nome como aparece no seletor de clientes (ex.: "gera um Pix de R$ 250 para a Dotto"), ou peça "Pix de todas as contas sem saldo".`, steps: [] };
    }
    const amount = parseAmount(message.replace(new RegExp(String(client.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " "));
    const { data: accs } = await sb.from("ad_accounts").select("id, name, client_id, funding_display, prepaid_balance, avg_daily_spend, days_left, last_topup_amount, last_topup_at, last_deposit_method").eq("client_id", client.id);
    const acc = (accs ?? []).find((a) => isPrepaid(a));
    if (!acc) return { reply: `${client.name} ${accs?.length ? "tem conta pós-paga (cartão ou boleto), então não usa Pix de recarga." : "ainda não tem conta de anúncios no Impacto Ads."}`, steps: [] };
    const value = amount ?? (num(acc.last_topup_amount) || null);
    if (!value) return { reply: `Qual valor do Pix para ${client.name}? Não achei valor na mensagem nem depósito anterior.`, steps: [] };
    if (value < 10) return { reply: `O Meta não aceita recarga abaixo de R$ 10,00. Qual valor para ${client.name}?`, steps: [] };
    const st = await upsertPix(sb, acc, value, amount ? `Pedido do Filipe no chat: Pix de ${money(value)}.` : `Valor do último depósito do cliente${acc.last_topup_at ? ` (${dia(String(acc.last_topup_at))})` : ""}.`, who);
    return { reply: `Pix de ${money(value)} para ${client.name} (conta ${acc.name ?? acc.id}, saldo ${money(num(acc.prepaid_balance))}): ${st}.${amount ? "" : " Usei o valor do último depósito."} O código sai no Gerenciador pelo seu Chrome e aparece na aba Financeiro.`, steps: [{ agent: "Financeiro", did: `Pedido de Pix de ${money(value)} para ${client.name}` }] };
  }
  return null;
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, x-client-info, apikey, x-cron-secret", "access-control-allow-methods": "POST, OPTIONS" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const h = req.headers.get("x-cron-secret");
  const { data: ok } = h ? await sb.rpc("check_cron_secret", { s: h }) : { data: false };
  if (!ok) return Response.json({ error: "não autorizado" }, { status: 401, headers: CORS });
  const body = await req.json().catch(() => ({}));
  try {
    const r = await run(sb, String(body.message ?? ""), body.client_id ? String(body.client_id) : null, String(body.who ?? "agentes"));
    return Response.json(r ?? { none: true }, { headers: CORS });
  } catch (e) { return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500, headers: CORS }); }
});
