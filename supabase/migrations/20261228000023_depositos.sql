-- Depósitos que o cliente fez na conta de anúncios (evento "Quantia adicionada ao saldo" do Meta),
-- separados das cobranças diárias do Meta. O último depósito define o valor do próximo Pix.
create table if not exists deposits (
  id bigserial primary key,
  ad_account_id text not null references ad_accounts(id) on delete cascade,
  client_id uuid references clients(id) on delete set null,
  amount numeric(12,2) not null,
  method text,
  deposited_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (ad_account_id, deposited_at, amount)
);
create index if not exists deposits_acc_time on deposits (ad_account_id, deposited_at desc);
alter table deposits enable row level security;
create policy "equipe_le_deposits" on public.deposits for select to authenticated using ((select public.is_team_member()));
alter table ad_accounts add column if not exists last_deposit_method text;
