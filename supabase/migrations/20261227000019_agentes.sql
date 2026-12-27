-- Impacto Ads — agentes: quadro de decisões, criativos da semana, Gestor IA, orquestrador e financeiro

-- ============ CRIATIVOS DA SEMANA ============
-- o criativo enviado à mão entra na semana (segunda-feira) em que foi enviado; a IA deixa a leitura dele aqui
alter table public.creative_assets
  add column if not exists week_of     date,
  add column if not exists notes       text,
  add column if not exists ai_review   jsonb,
  add column if not exists reviewed_at timestamptz;
create index if not exists creative_assets_week on public.creative_assets (client_id, week_of);

-- ============ QUADRO DE DECISÕES ============
-- esperando → aprovado → executando → aguardando resultado → decidido   (ou recusado / falhou)
create table if not exists public.decisions (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients(id) on delete cascade,
  source        text not null,                       -- criativos | gestor | orquestrador | financeiro
  agent         text not null default 'Gestor IA',
  title         text not null,
  rationale     text,
  action        jsonb not null default '{}'::jsonb,   -- {type: launch_creative|pause_ad|set_budget|client_message|note, ...}
  evidence      jsonb not null default '{}'::jsonb,
  expected      jsonb not null default '{}'::jsonb,   -- {metric, direction, baseline, window_days, text}
  result        jsonb,                                -- {measured, delta_pct, verdict: melhorou|piorou|neutro, text}
  status        text not null default 'esperando'
                check (status in ('esperando','aprovado','executando','aguardando','decidido','recusado','falhou')),
  creative_id   uuid references public.creative_assets(id) on delete set null,
  bundle_id     uuid,
  autopilot_id  uuid,
  error         text,
  measure_at    timestamptz,
  created_at    timestamptz not null default now(),
  decided_at    timestamptz,
  decided_by    text,
  executed_at   timestamptz,
  closed_at     timestamptz
);
create index if not exists decisions_board on public.decisions (status, created_at desc);
create index if not exists decisions_client on public.decisions (client_id, created_at desc);

-- o que cada decisão ensinou sobre o cliente (entra nas próximas análises)
create table if not exists public.client_learnings (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  decision_id uuid references public.decisions(id) on delete set null,
  verdict     text,
  text        text not null,
  created_at  timestamptz not null default now()
);
create index if not exists client_learnings_client on public.client_learnings (client_id, created_at desc);

-- ============ GESTOR IA: explicação das métricas ============
create table if not exists public.metric_explanations (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  since       date not null,
  until       date not null,
  data        jsonb not null,        -- números da semana × semana anterior, por anúncio
  headline    text not null,
  text        text not null,
  suggestion  jsonb,                 -- decisão sugerida (vira cartão no quadro com um toque)
  by_ai       boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists metric_explanations_client on public.metric_explanations (client_id, created_at desc);

-- ============ ORQUESTRADOR ============
create table if not exists public.agent_threads (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  title       text not null,
  created_by  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create table if not exists public.agent_messages (
  id          uuid primary key default gen_random_uuid(),
  thread_id   uuid not null references public.agent_threads(id) on delete cascade,
  role        text not null check (role in ('user','agent')),
  agent       text,
  content     text not null,
  steps       jsonb,                 -- o que cada agente fez
  bundle_id   uuid,
  created_at  timestamptz not null default now()
);
create index if not exists agent_messages_thread on public.agent_messages (thread_id, created_at);
create table if not exists public.approval_bundles (
  id          uuid primary key default gen_random_uuid(),
  client_id   uuid not null references public.clients(id) on delete cascade,
  thread_id   uuid references public.agent_threads(id) on delete cascade,
  title       text not null,
  summary     text,
  status      text not null default 'esperando' check (status in ('esperando','parcial','aprovado','recusado')),
  created_at  timestamptz not null default now()
);
alter table public.decisions add constraint decisions_bundle_fk foreign key (bundle_id) references public.approval_bundles(id) on delete set null;

-- ============ FINANCEIRO ============
alter table public.ad_accounts
  add column if not exists last_topup_amount numeric(14,2),
  add column if not exists last_topup_at     timestamptz,
  add column if not exists avg_daily_spend   numeric(14,2),
  add column if not exists days_left         numeric(8,1),
  add column if not exists finance_status    text,          -- ok | atencao | recarregar | sem_saldo | pos_pago
  add column if not exists finance_checked_at timestamptz;

-- pedido de recarga → o Pix é gerado no Gerenciador (tarefa no navegador) → pago quando o saldo sobe
create table if not exists public.payment_requests (
  id            uuid primary key default gen_random_uuid(),
  client_id     uuid not null references public.clients(id) on delete cascade,
  ad_account_id text not null references public.ad_accounts(id) on delete cascade,
  amount        numeric(14,2) not null,
  reason        text,
  balance_at    numeric(14,2),
  daily_spend   numeric(14,2),
  days_left     numeric(8,1),
  status        text not null default 'aguardando_pix'
                check (status in ('aguardando_pix','pix_gerado','pago','expirado','cancelado','erro')),
  pix_code      text,
  pix_expires_at timestamptz,
  generated_at  timestamptz,
  paid_at       timestamptz,
  error         text,
  created_by    text not null default 'Agente financeiro',
  created_at    timestamptz not null default now()
);
create unique index if not exists payment_requests_open on public.payment_requests (ad_account_id)
  where status in ('aguardando_pix','pix_gerado');
create index if not exists payment_requests_client on public.payment_requests (client_id, created_at desc);

-- valor da última recarga por Pix (conferido no histórico de pagamentos em dez/2026)
update public.ad_accounts a set last_topup_amount = v.amount
from (values ('act_1501154601200117',100),('act_170539210006029',200),('act_3068793076841584',150),
             ('act_2178430193049329',200),('act_4356520354659038',400),('act_1594041054930850',200),
             ('act_4399312640336770',300),('act_2609578089563743',150),('act_1869709674060404',300),
             ('act_1797884458182805',400),('act_1807609167015818',500),('act_191051087604375',200),
             ('act_4566216090190289',400),('act_1562640145540893',400)) v(id, amount)
where a.id = v.id;

-- ============ ACESSO: só a equipe ============
do $$
declare t text;
begin
  foreach t in array array['decisions','client_learnings','metric_explanations','agent_threads','agent_messages','approval_bundles','payment_requests']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "equipe_le_%1$s" on public.%1$I for select to authenticated using ((select public.is_team_member()))', t);
    execute format('create policy "equipe_edita_%1$s" on public.%1$I for update to authenticated using ((select public.is_team_member())) with check ((select public.is_team_member()))', t);
  end loop;
end $$;

-- ============ ROTINAS ============
-- 07h00 (Brasília): agente financeiro confere saldo de todas as contas e abre os pedidos de recarga
select cron.schedule('financeiro-diario', '0 10 * * *', $job$
  select net.http_post(
    url     := 'https://wjufrlarxkoulzyfgbga.supabase.co/functions/v1/agents',
    headers := jsonb_build_object('content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'impacto_cron_secret')),
    body    := '{"action": "finance_daily"}'::jsonb,
    timeout_milliseconds := 120000);
$job$);
-- de hora em hora (minuto 25): marca como pagos os Pix cujo saldo já entrou
select cron.schedule('financeiro-pagamentos', '25 * * * *', $job$
  select net.http_post(
    url     := 'https://wjufrlarxkoulzyfgbga.supabase.co/functions/v1/agents',
    headers := jsonb_build_object('content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'impacto_cron_secret')),
    body    := '{"action": "finance_payments"}'::jsonb,
    timeout_milliseconds := 60000);
$job$);
-- 07h40: mede o resultado das decisões executadas e grava o aprendizado
select cron.schedule('decisoes-medir', '40 10 * * *', $job$
  select net.http_post(
    url     := 'https://wjufrlarxkoulzyfgbga.supabase.co/functions/v1/agents',
    headers := jsonb_build_object('content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'impacto_cron_secret')),
    body    := '{"action": "measure"}'::jsonb,
    timeout_milliseconds := 120000);
$job$);
-- segunda 08h10: Gestor IA explica a semana de cada cliente ativo
select cron.schedule('gestor-semana', '10 11 * * 1', $job$
  select net.http_post(
    url     := 'https://wjufrlarxkoulzyfgbga.supabase.co/functions/v1/agents',
    headers := jsonb_build_object('content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'impacto_cron_secret')),
    body    := '{"action": "explain_all"}'::jsonb,
    timeout_milliseconds := 300000);
$job$);
