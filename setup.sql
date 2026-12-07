-- =====================================================================
--  SETUP — Prova do DiEx (questionário que dá cargo no servidor)
--  Roda no MESMO projeto do Supabase do Amigo Oculto: aproveita o login,
--  os perfis e o admin de lá. Tudo da prova tem prefixo qz_ e não mexe
--  em nenhuma tabela do amigo oculto. Rode este e depois o discord.sql.
--  Supabase → SQL Editor → New query → cole TUDO → Run.
--
--  Cria:
--   - qz_config:     título, descrição, nome do cargo, prova aberta/fechada
--   - qz_perguntas:  as perguntas (múltipla escolha ou discursiva)
--   - qz_gabarito:   a alternativa certa de cada pergunta (só o admin lê)
--   - qz_tentativas: a prova entregue de cada pessoa (uma por pessoa)
--  Tudo que muda dado passa por funções que conferem as regras aqui no
--  banco: mesmo mexendo no site pelo navegador, ninguém burla.
--  Pode rodar de novo sem perder dados.
-- =====================================================================

-- ---------------------------------------------------------------------
--  Usa o login, os perfis e o admin que JÁ EXISTEM no projeto do
--  Amigo Oculto (perfis, admins, eh_admin). Nada deles é alterado aqui.
-- ---------------------------------------------------------------------
do $$ begin
  if to_regclass('public.perfis') is null or to_regclass('public.admins') is null
     or to_regprocedure('public.eh_admin()') is null then
    raise exception 'Rode este SQL no projeto do Amigo Oculto (faltam perfis/admins).';
  end if;
end $$;

-- ---------------------------------------------------------------------
--  Configuração da prova (uma linha só)
-- ---------------------------------------------------------------------
create table if not exists public.qz_config (
  id            int primary key default 1 check (id = 1),
  titulo        text not null default 'Prova de admissão do DiEx'
                  check (char_length(titulo) between 1 and 120),
  descricao     text not null default
                  'Responda com sinceridade (ou não). Quem passar ganha o cargo. Quem reprovar ganha o nosso desprezo.'
                  check (char_length(descricao) <= 1500),
  cargo         text not null default 'Aprovado no DiEx'
                  check (char_length(cargo) between 1 and 60),
  aberto        boolean not null default false,
  atualizado_em timestamptz not null default now()
);
insert into public.qz_config (id) values (1) on conflict do nothing;

-- ---------------------------------------------------------------------
--  Perguntas e gabarito
-- ---------------------------------------------------------------------
create table if not exists public.qz_perguntas (
  id          uuid primary key default gen_random_uuid(),
  ordem       int not null default 0,
  tipo        text not null check (tipo in ('multipla', 'discursiva')),
  enunciado   text not null check (char_length(enunciado) between 1 and 500),
  ajuda       text check (char_length(ajuda) <= 300),
  opcoes      jsonb not null default '[]'::jsonb check (jsonb_typeof(opcoes) = 'array'),
  obrigatoria boolean not null default true,
  criada_em   timestamptz not null default now()
);
create index if not exists qz_perguntas_ordem on public.qz_perguntas (ordem);

-- a certa fica separada: a galera lê as perguntas, mas nunca o gabarito
create table if not exists public.qz_gabarito (
  pergunta_id uuid primary key references public.qz_perguntas(id) on delete cascade,
  certa       int not null check (certa >= 0)
);

-- ---------------------------------------------------------------------
--  Provas entregues (uma por pessoa)
--  respostas = { "<id da pergunta>": índice da alternativa | "texto" }
-- ---------------------------------------------------------------------
create table if not exists public.qz_tentativas (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  respostas   jsonb not null default '{}'::jsonb,
  enviado_em  timestamptz not null default now(),
  status      text not null default 'pendente'
                check (status in ('pendente', 'aprovado', 'reprovado')),
  acertos     int,
  total       int,
  comentario  text check (char_length(comentario) <= 500),
  avaliado_em timestamptz,
  cargo_dado  boolean not null default false
);
create index if not exists qz_tentativas_enviado on public.qz_tentativas (enviado_em desc);

-- ---------------------------------------------------------------------
--  Quem lê o quê
-- ---------------------------------------------------------------------
alter table public.qz_config     enable row level security;
alter table public.qz_perguntas  enable row level security;
alter table public.qz_gabarito   enable row level security;
alter table public.qz_tentativas enable row level security;

drop policy if exists "config visivel"      on public.qz_config;
drop policy if exists "perguntas da prova"  on public.qz_perguntas;
drop policy if exists "gabarito do admin"   on public.qz_gabarito;
drop policy if exists "minha prova"         on public.qz_tentativas;

create policy "config visivel" on public.qz_config for select using (true);
-- perguntas: com a prova aberta, para quem já entregou (rever a correção) e para o admin
create policy "perguntas da prova" on public.qz_perguntas for select to authenticated
  using (public.eh_admin()
      or (select aberto from public.qz_config where id = 1)
      or exists (select 1 from public.qz_tentativas t where t.user_id = auth.uid()));
create policy "gabarito do admin" on public.qz_gabarito for select to authenticated
  using (public.eh_admin());
create policy "minha prova" on public.qz_tentativas for select to authenticated
  using (user_id = auth.uid() or public.eh_admin());

-- ninguém grava direto nas tabelas: só pelas funções abaixo
revoke all on public.qz_config, public.qz_perguntas, public.qz_gabarito, public.qz_tentativas
  from anon, authenticated;
grant select on public.qz_config to anon, authenticated;
grant select on public.qz_perguntas, public.qz_gabarito, public.qz_tentativas to authenticated;

-- ---------------------------------------------------------------------
--  Conta acertos de uma prova com o gabarito atual
-- ---------------------------------------------------------------------
create or replace function public.qz_contar(p_respostas jsonb, out acertos int, out total int)
language sql stable security definer set search_path = public as $$
  select count(*) filter (where (p_respostas ->> g.pergunta_id::text) = g.certa::text)::int,
         count(*)::int
    from public.qz_gabarito g
    join public.qz_perguntas p on p.id = g.pergunta_id
   where p.tipo = 'multipla';
$$;

-- ---------------------------------------------------------------------
--  Entregar a prova
-- ---------------------------------------------------------------------
create or replace function public.qz_enviar(p_respostas jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  uid   uuid := auth.uid();
  q     record;
  v     jsonb;
  txt   text;
  limpo jsonb := '{}'::jsonb;
  n     int := 0;
begin
  if uid is null then raise exception 'Entre com o Discord primeiro.'; end if;
  if not (select aberto from qz_config where id = 1) then
    raise exception 'A prova está fechada.';
  end if;
  if exists (select 1 from qz_tentativas where user_id = uid) then
    raise exception 'Você já entregou a prova.';
  end if;
  if p_respostas is null or jsonb_typeof(p_respostas) <> 'object' then
    raise exception 'Respostas inválidas.';
  end if;

  for q in select * from qz_perguntas order by ordem, criada_em loop
    n := n + 1;
    v := p_respostas -> q.id::text;
    if q.tipo = 'multipla' then
      if v is null or jsonb_typeof(v) = 'null' then
        if q.obrigatoria then raise exception 'Falta responder a pergunta %.', n; end if;
      elsif jsonb_typeof(v) <> 'number' or (v #>> '{}') !~ '^[0-9]{1,2}$'
            or (v #>> '{}')::int >= jsonb_array_length(q.opcoes) then
        raise exception 'Resposta inválida na pergunta %. Recarregue a página.', n;
      else
        limpo := limpo || jsonb_build_object(q.id::text, (v #>> '{}')::int);
      end if;
    else
      txt := case when v is not null and jsonb_typeof(v) = 'string' then btrim(v #>> '{}') end;
      if coalesce(txt, '') = '' then
        if q.obrigatoria then raise exception 'Falta responder a pergunta %.', n; end if;
      elsif char_length(txt) > 2000 then
        raise exception 'A resposta da pergunta % passou de 2000 caracteres.', n;
      else
        limpo := limpo || jsonb_build_object(q.id::text, txt);
      end if;
    end if;
  end loop;

  if n = 0 then raise exception 'A prova ainda não tem perguntas.'; end if;
  insert into qz_tentativas (user_id, respostas) values (uid, limpo);
end $$;

-- Depois da correção, a pessoa vê o gabarito da própria prova
create or replace function public.qz_minha_correcao()
returns table (pergunta_id uuid, certa int)
language sql stable security definer set search_path = public as $$
  select g.pergunta_id, g.certa
    from qz_gabarito g
   where exists (select 1 from qz_tentativas t
                  where t.user_id = auth.uid() and t.status <> 'pendente');
$$;

-- ---------------------------------------------------------------------
--  Admin: configuração
-- ---------------------------------------------------------------------
create or replace function public.qz_salvar_config(
  p_titulo text, p_descricao text, p_cargo text, p_aberto boolean
) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if coalesce(btrim(p_titulo), '') = '' then raise exception 'O título não pode ficar vazio.'; end if;
  if coalesce(btrim(p_cargo), '') = ''  then raise exception 'Diga o nome do cargo.'; end if;
  update qz_config set
    titulo        = left(btrim(p_titulo), 120),
    descricao     = left(coalesce(btrim(p_descricao), ''), 1500),
    cargo         = left(btrim(p_cargo), 60),
    aberto        = coalesce(p_aberto, false),
    atualizado_em = now()
  where id = 1;
end $$;

-- ---------------------------------------------------------------------
--  Admin: perguntas
-- ---------------------------------------------------------------------
create or replace function public.qz_salvar_pergunta(
  p_id uuid, p_tipo text, p_enunciado text, p_ajuda text,
  p_opcoes jsonb, p_certa int, p_obrigatoria boolean
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  novo   uuid := p_id;
  ops    jsonb := '[]'::jsonb;
  item   jsonb;
  txt    text;
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if p_tipo not in ('multipla', 'discursiva') then raise exception 'Tipo de pergunta inválido.'; end if;
  if coalesce(btrim(p_enunciado), '') = '' then raise exception 'Escreva a pergunta.'; end if;

  if p_tipo = 'multipla' then
    if p_opcoes is null or jsonb_typeof(p_opcoes) <> 'array' then raise exception 'Alternativas inválidas.'; end if;
    for item in select * from jsonb_array_elements(p_opcoes) loop
      txt := case when jsonb_typeof(item) = 'string' then btrim(item #>> '{}') end;
      if coalesce(txt, '') = '' then raise exception 'Tem alternativa vazia.'; end if;
      ops := ops || to_jsonb(left(txt, 200));
    end loop;
    if jsonb_array_length(ops) < 2  then raise exception 'Coloque pelo menos 2 alternativas.'; end if;
    if jsonb_array_length(ops) > 10 then raise exception 'No máximo 10 alternativas.'; end if;
    if p_certa is not null and (p_certa < 0 or p_certa >= jsonb_array_length(ops)) then
      raise exception 'A alternativa certa não existe.';
    end if;
  end if;

  if novo is null then
    insert into qz_perguntas (ordem, tipo, enunciado, ajuda, opcoes, obrigatoria)
    values ((select coalesce(max(ordem), 0) + 1 from qz_perguntas), p_tipo,
            left(btrim(p_enunciado), 500), nullif(left(btrim(coalesce(p_ajuda, '')), 300), ''),
            ops, coalesce(p_obrigatoria, true))
    returning id into novo;
  else
    update qz_perguntas set
      tipo = p_tipo,
      enunciado = left(btrim(p_enunciado), 500),
      ajuda = nullif(left(btrim(coalesce(p_ajuda, '')), 300), ''),
      opcoes = ops,
      obrigatoria = coalesce(p_obrigatoria, true)
    where id = novo;
    if not found then raise exception 'Essa pergunta não existe mais.'; end if;
  end if;

  if p_tipo = 'multipla' and p_certa is not null then
    insert into qz_gabarito (pergunta_id, certa) values (novo, p_certa)
    on conflict (pergunta_id) do update set certa = excluded.certa;
  else
    delete from qz_gabarito where pergunta_id = novo;
  end if;
  return novo;
end $$;

create or replace function public.qz_apagar_pergunta(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  delete from qz_perguntas where id = p_id;
end $$;

-- p_dir: -1 sobe, 1 desce (troca de lugar com a vizinha)
create or replace function public.qz_mover_pergunta(p_id uuid, p_dir int) returns void
language plpgsql security definer set search_path = public as $$
declare
  lista uuid[];
  i     int;
  j     int;
  tmp   uuid;
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  select array_agg(id order by ordem, criada_em) into lista from qz_perguntas;
  i := array_position(lista, p_id);
  if i is null then return; end if;
  j := i + sign(p_dir)::int;
  if j < 1 or j > array_length(lista, 1) then return; end if;
  tmp := lista[i]; lista[i] := lista[j]; lista[j] := tmp;
  update qz_perguntas q set ordem = x.pos
    from unnest(lista) with ordinality as x(id, pos)
   where q.id = x.id;
end $$;

-- ---------------------------------------------------------------------
--  Admin: correção
-- ---------------------------------------------------------------------
create or replace function public.qz_avaliar(p_user uuid, p_status text, p_comentario text)
returns void
language plpgsql security definer set search_path = public as $$
declare
  c record;
  t qz_tentativas;
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if p_status not in ('pendente', 'aprovado', 'reprovado') then raise exception 'Status inválido.'; end if;
  select * into t from qz_tentativas where user_id = p_user;
  if t is null then raise exception 'Essa prova não existe mais.'; end if;
  select * into c from qz_contar(t.respostas);
  update qz_tentativas set
    status      = p_status,
    comentario  = nullif(left(btrim(coalesce(p_comentario, '')), 500), ''),
    acertos     = c.acertos,
    total       = c.total,
    avaliado_em = case when p_status = 'pendente' then null else now() end,
    cargo_dado  = case when p_status = 'aprovado' then cargo_dado else false end
  where user_id = p_user;
end $$;

create or replace function public.qz_marcar_cargo(p_user uuid, p_dado boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  update qz_tentativas set cargo_dado = coalesce(p_dado, false)
   where user_id = p_user and status = 'aprovado';
end $$;

-- apaga a prova entregue para a pessoa poder fazer de novo
create or replace function public.qz_liberar(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  delete from qz_tentativas where user_id = p_user;
end $$;

-- ---------------------------------------------------------------------
--  Quem pode chamar cada função
-- ---------------------------------------------------------------------
revoke all on function public.qz_contar(jsonb) from public, anon, authenticated;
revoke all on function public.qz_enviar(jsonb) from public, anon;
revoke all on function public.qz_minha_correcao() from public, anon;
revoke all on function public.qz_salvar_config(text, text, text, boolean) from public, anon;
revoke all on function public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean) from public, anon;
revoke all on function public.qz_apagar_pergunta(uuid) from public, anon;
revoke all on function public.qz_mover_pergunta(uuid, int) from public, anon;
revoke all on function public.qz_avaliar(uuid, text, text) from public, anon;
revoke all on function public.qz_marcar_cargo(uuid, boolean) from public, anon;
revoke all on function public.qz_liberar(uuid) from public, anon;
grant execute on function
  public.qz_enviar(jsonb),
  public.qz_minha_correcao(),
  public.qz_salvar_config(text, text, text, boolean),
  public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean),
  public.qz_apagar_pergunta(uuid),
  public.qz_mover_pergunta(uuid, int),
  public.qz_avaliar(uuid, text, text),
  public.qz_marcar_cargo(uuid, boolean),
  public.qz_liberar(uuid)
to authenticated;

-- ---------------------------------------------------------------------
--  Tempo real (o site atualiza sozinho quando algo muda)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['qz_config', 'qz_perguntas', 'qz_tentativas'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- Conferência: deve aparecer "ok"
select 'ok' as setup;
