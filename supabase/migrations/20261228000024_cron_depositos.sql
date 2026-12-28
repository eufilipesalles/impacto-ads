-- Lê todo dia às 06:45 (Brasília) os depósitos dos clientes no Meta, antes da conferência financeira das 07:00
select cron.schedule('depositos-diario', '45 9 * * *', $$
  select net.http_post(
    url     := 'https://wjufrlarxkoulzyfgbga.supabase.co/functions/v1/bm-inventory',
    headers := jsonb_build_object('content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'impacto_cron_secret')),
    body    := '{"action":"deposits","days":45}'::jsonb,
    timeout_milliseconds := 150000);
$$);
