-- Decisões vindas do sistema de tarefas da Impacto (app.impactobrasiloficial.com)
alter table decisions alter column client_id drop not null;
alter table decisions add column if not exists ext_source text;      -- 'tarefas'
alter table decisions add column if not exists ext_id text;          -- id da tarefa no sistema de tarefas
alter table decisions add column if not exists ext_client text;      -- nome do cliente lá
alter table decisions add column if not exists due_date date;        -- prazo da tarefa
alter table decisions add column if not exists autonomy text;        -- 'baixa' = Filipe pode deixar no automático
create unique index if not exists decisions_ext_uq on decisions (ext_source, ext_id) where ext_id is not null;
