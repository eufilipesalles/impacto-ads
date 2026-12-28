// Impacto Ads — levantamento das BMs: cada BM que o usuário do sistema enxerga, as BMs de clientes ligadas a ela,
// as contas de anúncio (próprias, de clientes e pedidos pendentes), o gasto dos últimos 30 dias e a situação no sistema.
// POST { } com x-cron-secret ou JWT da equipe.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.45.4";

const API = Deno.env.get("META_API_VERSION") ?? "v25.0";
const clean = (v: string | undefined) => (v ?? "").trim().replace(/^["']|["']$/g, "");
const A = clean(Deno.env.get("META_ACCESS_TOKEN"));
const B = clean(Deno.env.get("META_APP_SECRET"));
// a chave do app é um hexadecimal de 32 caracteres; se estiver no lugar do token, os dois foram trocados
const hex32 = (v: string) => /^[0-9a-f]{32}$/i.test(v);
const TOKEN = hex32(A) && !hex32(B) ? B : A;
const APP_KEY = TOKEN === A ? B : A;
type Json = Record<string, unknown>;

let proof = "";
async function sign() {
  if (!APP_KEY) return "";
  if (proof) return proof;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(APP_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(TOKEN));
  proof = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return proof;
}
async function graph(path: string, params: Record<string, string> = {}): Promise<Json> {
  const url = new URL(path.startsWith("http") ? path : `https://graph.facebook.com/${API}/${path}`);
  if (!path.startsWith("http")) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    url.searchParams.set("access_token", TOKEN);
    const p = await sign();
    if (p) url.searchParams.set("appsecret_proof", p);
  }
  const res = await fetch(url);
  const j = (await res.json().catch(() => ({}))) as Json;
  if (!res.ok) throw new Error(((j.error as Json | undefined)?.message as string) ?? res.statusText);
  return j;
}
async function all(path: string, params: Record<string, string>) {
  const out: Json[] = [];
  let page = await graph(path, { limit: "200", ...params });
  for (;;) {
    out.push(...((page.data as Json[]) ?? []));
    const next = (page.paging as Json | undefined)?.next as string | undefined;
    if (!next) break;
    page = await graph(next);
  }
  return out;
}

const STATUS: Record<number, string> = { 1: "Ativa", 2: "Desativada", 3: "Pagamento pendente", 7: "Em análise de risco", 8: "Liquidação pendente", 9: "Em período de carência", 100: "Fechamento pendente", 101: "Fechada" };
const F = "id,name,account_status,currency,amount_spent,business{id,name},owner,created_time,insights.date_preset(last_30d){spend},insights.date_preset(last_90d).as(gasto_trimestre){spend}";

async function inventory(sb: SupabaseClient, bmHint?: string) {
  const errors: string[] = [];
  const safe = async (label: string, f: () => Promise<Json[]>) => { try { return await f(); } catch (e) { errors.push(`${label}: ${e instanceof Error ? e.message : e}`); return [] as Json[]; } };
  const me = await graph("me", { fields: "id,name" }).catch(() => ({} as Json));
  const [{ data: known }, { data: reqs }] = await Promise.all([
    sb.from("ad_accounts").select("id, client_id, clients(name, active)"),
    sb.from("ad_account_requests").select("id, client_name, status, bm_id, note"),
  ]);
  const byId = new Map((known ?? []).map((k) => [k.id as string, k]));

  // 1) todas as contas: as que o usuário do sistema enxerga + as cadastradas no sistema
  const raw = new Map<string, Json>();
  for (const a of await safe("me/adaccounts", () => all("me/adaccounts", { fields: F + ",agencies{id,name}" }))) raw.set(String(a.id), a);
  for (const k of known ?? []) {
    if (raw.has(k.id as string)) continue;
    try { raw.set(k.id as string, await graph(k.id as string, { fields: F + ",agencies{id,name}" })); }
    catch (e) { raw.set(k.id as string, { id: k.id, _error: e instanceof Error ? e.message : String(e) }); }
  }

  // 2) quem é a BM Impacto: a parceira que aparece em mais contas (ou a informada)
  const agencyCount = new Map<string, { id: string; name: string; n: number }>();
  for (const a of raw.values()) for (const ag of (((a.agencies as Json | undefined)?.data as Json[]) ?? [])) {
    const cur = agencyCount.get(String(ag.id)) ?? { id: String(ag.id), name: String(ag.name ?? ag.id), n: 0 };
    cur.n++; agencyCount.set(cur.id, cur);
  }
  const agencies = [...agencyCount.values()].sort((x, y) => y.n - x.n);
  const impacto = bmHint ? agencies.find((a) => a.id === bmHint) ?? { id: bmHint, name: "BM informada", n: 0 } : agencies[0] ?? null;

  const accounts = [...raw.values()].map((a) => {
    const k = byId.get(String(a.id));
    const c = k?.clients as unknown as { name: string; active: boolean } | null;
    const ins = ((a.insights as Json | undefined)?.data as Json[] | undefined)?.[0];
    const ags = (((a.agencies as Json | undefined)?.data as Json[]) ?? []).map((g) => String(g.name ?? g.id));
    return { id: a.id, name: a.name ?? null, error: a._error ?? null, status: a._error ? "sem acesso" : STATUS[Number(a.account_status)] ?? String(a.account_status ?? "—"),
      owner_bm: (a.business as Json | undefined)?.name ?? null, owner_bm_id: (a.business as Json | undefined)?.id ?? a.owner ?? null,
      partners: ags, impacto_partner: impacto ? ags.includes(impacto.name) : null,
      spend_30d: ins ? Number(ins.spend) : 0, amount_spent: a.amount_spent ? Number(a.amount_spent) / 100 : 0, created: a.created_time ?? null,
      in_system: !!k, client: c?.name ?? null, client_active: c?.active ?? null };
  });

  // 3) visão da BM Impacto (pede business_management; se faltar, fica nos erros)
  let bm: Json | null = null;
  if (impacto) {
    const info = await graph(impacto.id, { fields: "id,name,verification_status,created_time" }).catch((e) => { errors.push(`BM ${impacto.name}: ${e instanceof Error ? e.message : e}`); return null; });
    const client = await safe("contas de clientes da BM", () => all(`${impacto.id}/client_ad_accounts`, { fields: F }));
    const owned = await safe("contas próprias da BM", () => all(`${impacto.id}/owned_ad_accounts`, { fields: F }));
    const pending = await safe("pedidos pendentes da BM", () => all(`${impacto.id}/pending_client_ad_accounts`, { fields: "ad_account{id,name},access_status" }));
    const clientBms = await safe("BMs de clientes", () => all(`${impacto.id}/clients`, { fields: "id,name,verification_status,created_time" }));
    bm = { id: impacto.id, name: (info?.name as string) ?? impacto.name, info, client_accounts: client, owned_accounts: owned, pending_accounts: pending, client_businesses: clientBms };
  }
  return { user: me, impacto: bm, partners_seen: agencies, accounts, requests: reqs ?? [], errors, at: new Date().toISOString() };
}


// ---------- depósitos do cliente (evento "Quantia adicionada ao saldo"), não as cobranças do Meta ----------
async function syncDeposits(sb: SupabaseClient, only: string[] | null, days: number) {
  let q = sb.from("ad_accounts").select("id, client_id, funding_display");
  if (only?.length) q = q.in("id", only);
  const { data: accs } = await q;
  const since = String(Math.floor(Date.now() / 1000) - days * 86400);
  const errors: string[] = []; let found = 0, paid = 0;
  for (const a of accs ?? []) {
    let evs: Json[] = [];
    try { evs = (await all(`${a.id}/activities`, { fields: "event_type,event_time,extra_data", since })).filter((e) => e.event_type === "funding_event_successful"); }
    catch (e) { errors.push(`${a.id}: ${e instanceof Error ? e.message : e}`); continue; }
    const rows = evs.map((e) => {
      let x: Json = {}; try { x = JSON.parse(String(e.extra_data ?? "{}")); } catch { /* */ }
      return { ad_account_id: a.id, client_id: a.client_id, amount: Number(x.amount ?? 0) / 100, method: String(x.network_id ?? "") || null, deposited_at: String(e.event_time) };
    }).filter((r) => r.amount > 0);
    if (!rows.length) continue;
    found += rows.length;
    await sb.from("deposits").upsert(rows, { onConflict: "ad_account_id,deposited_at,amount", ignoreDuplicates: true });
    const last = rows.sort((x, y) => y.deposited_at.localeCompare(x.deposited_at))[0];
    await sb.from("ad_accounts").update({ last_topup_amount: last.amount, last_topup_at: last.deposited_at, last_deposit_method: last.method }).eq("id", a.id);
    // Pix gerado e depositado depois: marca o pedido como pago
    const { data: open } = await sb.from("payment_requests").select("id, amount, generated_at, created_at").eq("ad_account_id", a.id).in("status", ["pix_gerado", "aguardando_pix"]);
    for (const r of open ?? []) {
      const after = rows.find((d) => d.deposited_at >= String(r.generated_at ?? r.created_at) && Math.abs(d.amount - Number(r.amount)) < 0.5);
      if (after) { await sb.from("payment_requests").update({ status: "pago", paid_at: after.deposited_at }).eq("id", r.id); paid++; }
    }
  }
  return { accounts: (accs ?? []).length, deposits: found, paid, errors: errors.slice(0, 10) };
}

const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type, x-client-info, apikey", "access-control-allow-methods": "POST, OPTIONS" };
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const h = req.headers.get("x-cron-secret");
  const { data: ok } = h ? await sb.rpc("check_cron_secret", { s: h }) : { data: false };
  if (!ok) {
    const jwt = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    const { data } = jwt ? await sb.auth.getUser(jwt) : { data: { user: null } };
    const { data: m } = data.user ? await sb.from("team_members").select("email").eq("email", (data.user.email ?? "").toLowerCase()).maybeSingle() : { data: null };
    if (!m) return Response.json({ error: "não autorizado" }, { status: 401, headers: CORS });
  }
  const body = await req.json().catch(() => ({}));
  if (body.action === "deposits") return Response.json(await syncDeposits(sb, (body.accounts as string[] | undefined) ?? null, Number(body.days ?? 120)), { headers: CORS });
  try { return Response.json(await inventory(sb, body.bm_id ? String(body.bm_id) : undefined), { headers: CORS }); }
  catch (e) { return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500, headers: CORS }); }
});
