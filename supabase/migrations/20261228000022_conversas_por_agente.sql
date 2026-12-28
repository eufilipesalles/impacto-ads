-- Conversa separada por agente (theo, nina = Filipe, caio) e conversas sobre todos os clientes
alter table agent_threads add column if not exists agent text not null default 'theo';
alter table agent_threads alter column client_id drop not null;
alter table approval_bundles alter column client_id drop not null;
