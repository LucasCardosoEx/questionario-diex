-- =====================================================================
--  SETUP — ProvEx (questionário que dá cargo no servidor)
--  Roda no MESMO projeto do Supabase do Amigo Oculto: aproveita o login,
--  os perfis e o admin de lá. Tudo da prova tem prefixo qz_ e não mexe
--  em nenhuma tabela do amigo oculto. Rode este e depois o discord.sql.
--  Supabase → SQL Editor → New query → cole TUDO → Run.
--
--  Cria:
--   - qz_config:     título, descrição, nome do cargo, prova aberta/fechada
--   - qz_perguntas:  as perguntas (múltipla escolha ou discursiva), com
--                    imagem opcional no enunciado e nas alternativas e peso
--   - qz-imagens:    pasta das imagens (o site já manda reduzidas, em WEBP)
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
  titulo        text not null default 'Prova do cargo do DiEx'
                  check (char_length(titulo) between 1 and 120),
  descricao     text not null default
                  'Se tem placa, tem história, essa prova surgiu por tretinhas do tipo "Pq tirou meu cargo!? 😡😡", pra evitar isso, fiz uma prova básica pra quem realmente é do DiEx. Acerte ao menos 6, ou nos convença com uma boa resposta discursiva :)'
                  check (char_length(descricao) <= 1500),
  cargo         text not null default 'Aprovado no DiEx'
                  check (char_length(cargo) between 1 and 60),
  aberto        boolean not null default false,
  atualizado_em timestamptz not null default now()
);
insert into public.qz_config (id) values (1) on conflict do nothing;
alter table public.qz_config alter column descricao set default 'Se tem placa, tem história, essa prova surgiu por tretinhas do tipo "Pq tirou meu cargo!? 😡😡", pra evitar isso, fiz uma prova básica pra quem realmente é do DiEx. Acerte ao menos 6, ou nos convença com uma boa resposta discursiva :)';
alter table public.qz_config alter column titulo set default 'Prova do cargo do DiEx';
-- título antigo ("de admissão") vira "do cargo" (só se ninguém trocou)
update public.qz_config set titulo = 'Prova do cargo do DiEx'
 where id = 1 and titulo = 'Prova de admissão do DiEx';
-- troca o texto antigo de exemplo pela descrição oficial (só se ninguém editou ainda)
update public.qz_config set descricao = 'Se tem placa, tem história, essa prova surgiu por tretinhas do tipo "Pq tirou meu cargo!? 😡😡", pra evitar isso, fiz uma prova básica pra quem realmente é do DiEx. Acerte ao menos 6, ou nos convença com uma boa resposta discursiva :)'
 where id = 1 and descricao = 'Responda com sinceridade (ou não). Quem passar ganha o cargo. Quem reprovar ganha o nosso desprezo.';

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

-- imagens (caminhos na pasta qz-imagens) e o peso da questão em décimos
alter table public.qz_perguntas add column if not exists imagem     text;
alter table public.qz_perguntas add column if not exists opcoes_img jsonb not null default '[]'::jsonb;
alter table public.qz_perguntas add column if not exists pontos     numeric(3,1) not null default 1.0;
alter table public.qz_perguntas add column if not exists video      text;
-- diz se a questão conta ponto (tem gabarito) sem revelar qual é a certa
alter table public.qz_perguntas add column if not exists vale_ponto boolean not null default false;
-- peso de 0 (não conta) a 99,9
alter table public.qz_perguntas drop constraint if exists qz_pontos_validos;
alter table public.qz_perguntas add constraint qz_pontos_validos check (pontos between 0 and 99.9);
-- discursivas também valem ponto (a nota é dada pelo admin na correção)
update public.qz_perguntas set vale_ponto = (pontos > 0)
 where tipo = 'discursiva' and vale_ponto <> (pontos > 0);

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
alter table public.qz_tentativas add column if not exists nota     numeric(6,1);
alter table public.qz_tentativas add column if not exists nota_max numeric(6,1);
-- nota que o admin deu em cada discursiva: { "<id da pergunta>": 1.5 }
alter table public.qz_tentativas add column if not exists notas_disc jsonb not null default '{}'::jsonb;

create table if not exists public.qz_fazendo (
  user_id     uuid primary key references auth.users(id) on delete cascade,
  respondidas int not null default 0,
  total       int not null default 0,
  atual       int,
  comecou_em  timestamptz not null default now(),
  visto_em    timestamptz not null default now()
);
alter table public.qz_fazendo enable row level security;
drop policy if exists "fazendo do admin" on public.qz_fazendo;
create policy "fazendo do admin" on public.qz_fazendo for select to authenticated
  using (public.eh_admin());
revoke all on public.qz_fazendo from anon, authenticated;
grant select on public.qz_fazendo to authenticated;

-- ---------------------------------------------------------------------
--  Só conta login feito pelo Discord. Se alguém criar conta por e-mail
--  (caso o login por e-mail esteja ligado no Supabase), essa conta não vê
--  as perguntas nem consegue entregar a prova.
-- ---------------------------------------------------------------------
create or replace function public.qz_eh_discord() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (
    select 1 from auth.users
     where id = auth.uid()
       and (raw_app_meta_data->>'provider' = 'discord'
            or coalesce(raw_app_meta_data->'providers', '[]'::jsonb) ? 'discord'));
$$;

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
      or (public.qz_eh_discord()
          and ((select aberto from public.qz_config where id = 1)
               or exists (select 1 from public.qz_tentativas t where t.user_id = auth.uid()))));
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
drop function if exists public.qz_contar(jsonb);
drop function if exists public.qz_contar(jsonb, jsonb);
-- acertos/total contam só as objetivas com gabarito;
-- a nota soma as objetivas certas + as notas dadas nas discursivas
create or replace function public.qz_contar(
  p_respostas jsonb, p_notas jsonb,
  out acertos int, out total int, out nota numeric, out nota_max numeric)
language sql stable security definer set search_path = public as $$
  with obj as (
    select count(*) filter (where (p_respostas ->> g.pergunta_id::text) = g.certa::text)::int as acertos,
           count(*)::int as total,
           coalesce(sum(p.pontos) filter (where (p_respostas ->> g.pergunta_id::text) = g.certa::text), 0) as nota,
           coalesce(sum(p.pontos), 0) as nota_max
      from public.qz_gabarito g
      join public.qz_perguntas p on p.id = g.pergunta_id
     where p.tipo = 'multipla' and p.pontos > 0
  ), disc as (
    select coalesce(sum(least(p.pontos, greatest(0,
             case when jsonb_typeof(coalesce(p_notas, '{}'::jsonb) -> p.id::text) = 'number'
                  then (p_notas ->> p.id::text)::numeric else 0 end))), 0) as nota,
           coalesce(sum(p.pontos), 0) as nota_max
      from public.qz_perguntas p
     where p.tipo = 'discursiva' and p.pontos > 0
  )
  select obj.acertos, obj.total, obj.nota + disc.nota, obj.nota_max + disc.nota_max from obj, disc;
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
  if uid is null or not qz_eh_discord() then raise exception 'Entre com o Discord primeiro.'; end if;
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
  begin
    insert into qz_tentativas (user_id, respostas) values (uid, limpo);
  exception when unique_violation then
    -- dois cliques ao mesmo tempo: a primeira entrega vale
    raise exception 'Você já entregou a prova.';
  end;
  delete from qz_fazendo where user_id = uid;
end $$;

-- ---------------------------------------------------------------------
--  Quem está fazendo a prova agora (só o admin vê)
--  O site da pessoa avisa o progresso enquanto ela responde.
-- ---------------------------------------------------------------------
create or replace function public.qz_estou_fazendo(p_respondidas int, p_total int, p_atual int)
returns void
language plpgsql security definer set search_path = public as $$
declare uid uuid := auth.uid();
begin
  if uid is null or not qz_eh_discord() then return; end if;
  if eh_admin() then return; end if; -- o admin testando não conta
  if not (select aberto from qz_config where id = 1) then return; end if;
  if exists (select 1 from qz_tentativas where user_id = uid) then return; end if;
  insert into qz_fazendo (user_id, respondidas, total, atual)
  values (uid, least(greatest(coalesce(p_respondidas, 0), 0), 500),
               least(greatest(coalesce(p_total, 0), 0), 500),
               least(greatest(p_atual, 1), 500))
  on conflict (user_id) do update set
    respondidas = excluded.respondidas,
    total       = excluded.total,
    atual       = coalesce(excluded.atual, qz_fazendo.atual),
    visto_em    = now()
  -- no máximo uma gravação a cada 2 s por pessoa (segura quem tentar inundar)
  where qz_fazendo.visto_em < now() - interval '2 seconds';
  -- limpa quem largou a prova faz tempo
  delete from qz_fazendo where visto_em < now() - interval '1 day';
end $$;

-- A pessoa NÃO vê o gabarito nem depois da correção (pra ninguém passar
-- as respostas pros outros). Remove a função antiga que mostrava.
drop function if exists public.qz_minha_correcao();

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
-- caminho de imagem aceito: perguntas/<uuid>.webp (ou .jpg) que já está na pasta
create or replace function public.qz_imagem_ok(p text) returns boolean
language sql stable security definer set search_path = public, storage as $$
  select p is null or (
    p ~ '^perguntas/[0-9a-f-]{36}\.(webp|jpg)$'
    and exists (select 1 from storage.objects where bucket_id = 'qz-imagens' and name = p));
$$;

-- vídeo aceito: videos/<uuid>.mp4 que já está na pasta qz-videos
create or replace function public.qz_video_ok(p text) returns boolean
language sql stable security definer set search_path = public, storage as $$
  select p is null or (
    p ~ '^videos/[0-9a-f-]{36}\.mp4$'
    and exists (select 1 from storage.objects where bucket_id = 'qz-videos' and name = p));
$$;

drop function if exists public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean);
drop function if exists public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean, text, jsonb, numeric);
create or replace function public.qz_salvar_pergunta(
  p_id uuid, p_tipo text, p_enunciado text, p_ajuda text,
  p_opcoes jsonb, p_certa int, p_obrigatoria boolean,
  p_imagem text, p_opcoes_img jsonb, p_pontos numeric, p_video text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  novo   uuid := p_id;
  ops    jsonb := '[]'::jsonb;
  imgs   jsonb := '[]'::jsonb;
  txt    text;
  img    text;
  i      int;
  n      int;
  pts    numeric(3,1);
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if p_tipo not in ('multipla', 'discursiva') then raise exception 'Tipo de pergunta inválido.'; end if;
  if coalesce(btrim(p_enunciado), '') = '' then raise exception 'Escreva a pergunta.'; end if;
  if not qz_imagem_ok(nullif(p_imagem, '')) then raise exception 'A imagem da pergunta não foi encontrada. Envie de novo.'; end if;
  if not qz_video_ok(nullif(p_video, '')) then raise exception 'O vídeo da pergunta não foi encontrado. Envie de novo.'; end if;
  pts := round(coalesce(p_pontos, 1), 1);
  if pts < 0 or pts > 99.9 then raise exception 'O peso vai de 0 a 99,9.'; end if;

  if p_tipo = 'multipla' then
    if p_opcoes is null or jsonb_typeof(p_opcoes) <> 'array' then raise exception 'Alternativas inválidas.'; end if;
    n := jsonb_array_length(p_opcoes);
    if n < 2  then raise exception 'Coloque pelo menos 2 alternativas.'; end if;
    if n > 10 then raise exception 'No máximo 10 alternativas.'; end if;
    if p_opcoes_img is not null and jsonb_typeof(p_opcoes_img) <> 'array' then raise exception 'Imagens inválidas.'; end if;
    for i in 0 .. n - 1 loop
      txt := case when jsonb_typeof(p_opcoes -> i) = 'string' then btrim(p_opcoes ->> i) else '' end;
      img := case when p_opcoes_img is not null and jsonb_typeof(p_opcoes_img -> i) = 'string'
                  then nullif(p_opcoes_img ->> i, '') end;
      if not qz_imagem_ok(img) then raise exception 'A imagem da alternativa % não foi encontrada. Envie de novo.', i + 1; end if;
      if txt = '' and img is null then raise exception 'A alternativa % está vazia (coloque texto ou imagem).', i + 1; end if;
      ops  := ops  || to_jsonb(left(txt, 200));
      imgs := imgs || coalesce(to_jsonb(img), 'null'::jsonb);
    end loop;
    if p_certa is not null and (p_certa < 0 or p_certa >= n) then
      raise exception 'A alternativa certa não existe.';
    end if;
  end if;

  if novo is null then
    insert into qz_perguntas (ordem, tipo, enunciado, ajuda, opcoes, opcoes_img, imagem, video, pontos, obrigatoria)
    values ((select coalesce(max(ordem), 0) + 1 from qz_perguntas), p_tipo,
            left(btrim(p_enunciado), 500), nullif(left(btrim(coalesce(p_ajuda, '')), 300), ''),
            ops, imgs, nullif(p_imagem, ''), nullif(p_video, ''), pts, coalesce(p_obrigatoria, true))
    returning id into novo;
  else
    update qz_perguntas set
      tipo = p_tipo,
      enunciado = left(btrim(p_enunciado), 500),
      ajuda = nullif(left(btrim(coalesce(p_ajuda, '')), 300), ''),
      opcoes = ops,
      opcoes_img = imgs,
      imagem = nullif(p_imagem, ''),
      video = nullif(p_video, ''),
      pontos = pts,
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
  update qz_perguntas set vale_ponto = pts > 0 and (p_tipo = 'discursiva' or p_certa is not null)
   where id = novo;
  return novo;
end $$;

-- ---------------------------------------------------------------------
--  Pasta das imagens das perguntas (pública para ler, só o admin envia)
--  O site já reduz e converte as imagens antes de enviar (WEBP, leve).
-- ---------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('qz-imagens', 'qz-imagens', true, 1048576, array['image/webp', 'image/jpeg'])
on conflict (id) do update set
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "qz imagens envia" on storage.objects;
drop policy if exists "qz imagens ve"    on storage.objects;
drop policy if exists "qz imagens apaga" on storage.objects;
create policy "qz imagens envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'qz-imagens' and public.eh_admin()
              and name ~ '^perguntas/[0-9a-f-]{36}\.(webp|jpg)$');
create policy "qz imagens ve" on storage.objects for select to authenticated
  using (bucket_id = 'qz-imagens' and public.eh_admin());
create policy "qz imagens apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'qz-imagens' and public.eh_admin());

-- Pasta dos vídeos (MP4). O site recomprime antes de enviar; limite de 25 MB.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('qz-videos', 'qz-videos', true, 26214400, array['video/mp4'])
on conflict (id) do update set
  public = true,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "qz videos envia" on storage.objects;
drop policy if exists "qz videos ve"    on storage.objects;
drop policy if exists "qz videos apaga" on storage.objects;
create policy "qz videos envia" on storage.objects for insert to authenticated
  with check (bucket_id = 'qz-videos' and public.eh_admin()
              and name ~ '^videos/[0-9a-f-]{36}\.mp4$');
create policy "qz videos ve" on storage.objects for select to authenticated
  using (bucket_id = 'qz-videos' and public.eh_admin());
create policy "qz videos apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'qz-videos' and public.eh_admin());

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
  select * into c from qz_contar(t.respostas, t.notas_disc);
  update qz_tentativas set
    status      = p_status,
    comentario  = nullif(left(btrim(coalesce(p_comentario, '')), 500), ''),
    -- voltar para pendente esconde a nota de novo
    acertos     = case when p_status = 'pendente' then null else c.acertos end,
    total       = case when p_status = 'pendente' then null else c.total end,
    nota        = case when p_status = 'pendente' then null else c.nota end,
    nota_max    = case when p_status = 'pendente' then null else c.nota_max end,
    avaliado_em = case when p_status = 'pendente' then null else now() end,
    cargo_dado  = case when p_status = 'aprovado' then cargo_dado else false end
  where user_id = p_user;
end $$;

-- admin dá a nota de uma discursiva (null tira a nota). A nota final é recalculada.
create or replace function public.qz_dar_nota(p_user uuid, p_pergunta uuid, p_valor numeric)
returns numeric
language plpgsql security definer set search_path = public as $$
declare
  q  qz_perguntas;
  t  qz_tentativas;
  v  numeric(4,1);
  ns jsonb;
  c  record;
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  select * into q from qz_perguntas where id = p_pergunta;
  if q is null or q.tipo <> 'discursiva' then raise exception 'Essa pergunta não é discursiva.'; end if;
  select * into t from qz_tentativas where user_id = p_user;
  if t is null then raise exception 'Essa prova não existe mais.'; end if;
  if p_valor is null then
    ns := t.notas_disc - p_pergunta::text;
  else
    v := round(p_valor, 1);
    if v < 0 or v > q.pontos then
      raise exception 'A nota dessa pergunta vai de 0 a %.', replace(q.pontos::text, '.', ',');
    end if;
    ns := t.notas_disc || jsonb_build_object(p_pergunta::text, v);
  end if;
  select * into c from qz_contar(t.respostas, ns);
  -- enquanto a prova está para corrigir, a nota fica só com o admin
  -- (o painel calcula na hora); ela é gravada na correção
  update qz_tentativas set
    notas_disc = ns,
    acertos  = case when status = 'pendente' then null else c.acertos end,
    total    = case when status = 'pendente' then null else c.total end,
    nota     = case when status = 'pendente' then null else c.nota end,
    nota_max = case when status = 'pendente' then null else c.nota_max end
  where user_id = p_user;
  return v;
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
revoke all on function public.qz_contar(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.qz_dar_nota(uuid, uuid, numeric) from public, anon;
revoke all on function public.qz_estou_fazendo(int, int, int) from public, anon;
revoke all on function public.qz_imagem_ok(text) from public, anon, authenticated;
revoke all on function public.qz_video_ok(text) from public, anon, authenticated;
revoke all on function public.qz_eh_discord() from public, anon;
grant execute on function public.qz_eh_discord() to authenticated;
revoke all on function public.qz_enviar(jsonb) from public, anon;
revoke all on function public.qz_salvar_config(text, text, text, boolean) from public, anon;
revoke all on function public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean, text, jsonb, numeric, text) from public, anon;
revoke all on function public.qz_apagar_pergunta(uuid) from public, anon;
revoke all on function public.qz_mover_pergunta(uuid, int) from public, anon;
revoke all on function public.qz_avaliar(uuid, text, text) from public, anon;
revoke all on function public.qz_marcar_cargo(uuid, boolean) from public, anon;
revoke all on function public.qz_liberar(uuid) from public, anon;
grant execute on function
  public.qz_enviar(jsonb),
  public.qz_salvar_config(text, text, text, boolean),
  public.qz_salvar_pergunta(uuid, text, text, text, jsonb, int, boolean, text, jsonb, numeric, text),
  public.qz_apagar_pergunta(uuid),
  public.qz_mover_pergunta(uuid, int),
  public.qz_avaliar(uuid, text, text),
  public.qz_dar_nota(uuid, uuid, numeric),
  public.qz_estou_fazendo(int, int, int),
  public.qz_marcar_cargo(uuid, boolean),
  public.qz_liberar(uuid)
to authenticated;

-- ---------------------------------------------------------------------
--  Tempo real (o site atualiza sozinho quando algo muda)
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['qz_config', 'qz_perguntas', 'qz_tentativas', 'qz_fazendo'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- o admin não aparece no "fazendo agora"
delete from public.qz_fazendo where user_id in (select user_id from public.admins);

-- provas ainda para corrigir não guardam nota (versões antigas gravavam)
update public.qz_tentativas
   set acertos = null, total = null, nota = null, nota_max = null
 where status = 'pendente' and (nota is not null or acertos is not null);

-- ---------------------------------------------------------------------
--  Conferência (igual aos outros sites): o certo é
--  admins = 1, tabelas_com_rls = 5, pastas_publicas = 2, funcoes_abertas = 0
-- ---------------------------------------------------------------------
select
  (select count(*) from public.admins) as admins,
  (select count(*) from pg_tables
    where schemaname = 'public' and tablename like 'qz\_%' and rowsecurity) as tabelas_com_rls,
  (select count(*) from storage.buckets where id in ('qz-imagens', 'qz-videos') and public) as pastas_publicas,
  (select count(*) from information_schema.routine_privileges
    where routine_schema = 'public' and routine_name like 'qz\_%' and grantee in ('anon', 'PUBLIC')) as funcoes_abertas,
  (select count(*) from public.qz_perguntas) as perguntas,
  (select count(*) from public.qz_tentativas) as provas_entregues;
