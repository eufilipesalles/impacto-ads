-- a equipe marca o criativo na semana e escreve a nota direto pelo painel
create policy "equipe_edita_creative_assets" on public.creative_assets for update to authenticated
  using ((select public.is_team_member())) with check ((select public.is_team_member()));
