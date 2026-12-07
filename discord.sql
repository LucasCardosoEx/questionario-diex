-- =====================================================================
--  Prova do DiEx → avisos no Discord (webhook)
--  Mesmo esquema do Awards e do Amigo Oculto. Rode DEPOIS do setup.sql.
--
--  O que avisa:
--   • 📝 Alguém entregou a prova (pra você saber que tem correção)
--   • ✅ Passou  → marca a pessoa e diz qual cargo ela ganhou
--   • ❌ Reprovou → marca a pessoa (com uma zoeira)
--   • 📊 Boletim (botão no painel): a nota de cada um corrigido, sem marcar ninguém
--  Nada das respostas vai pro canal: só o resultado e os acertos.
--
--  O LINK DO WEBHOOK NÃO FICA NESTE ARQUIVO. Depois de rodar este SQL,
--  rode SEPARADO, numa query nova (e não salve essa query):
--
--    select vault.create_secret('COLE_O_LINK_DO_WEBHOOK_AQUI', 'qz_discord_webhook');
--
--  Para trocar o link depois:
--    select vault.update_secret(
--      (select id from vault.secrets where name = 'qz_discord_webhook'),
--      'NOVO_LINK');
--
--  Testar: botão "Testar webhook" na aba Ajustes do painel do admin,
--  ou aqui:  select qz_bot.testar();
--
--  Desligar tudo sem apagar:        update qz_bot.ajustes set ligado = false;
--  Religar:                         update qz_bot.ajustes set ligado = true;
--  Não avisar quando alguém entrega: update qz_bot.ajustes set avisar_entregas = false;
--  Não marcar (pingar) a pessoa:     update qz_bot.ajustes set marcar = false;
--
--  Pode rodar de novo quantas vezes quiser (não apaga nada).
-- =====================================================================

create extension if not exists pg_net with schema extensions;

-- schema privado: não aparece na API do site
create schema if not exists qz_bot;
revoke all on schema qz_bot from public;
do $$ begin
  revoke all on schema qz_bot from anon, authenticated;
exception when undefined_object then null; end $$;

create table if not exists qz_bot.ajustes (
  id              int primary key default 1 check (id = 1),
  site            text not null,
  ligado          boolean not null default true,
  avisar_entregas boolean not null default true,
  marcar          boolean not null default true
);
insert into qz_bot.ajustes (id, site)
values (1, 'https://lucascardosoex.github.io/questionario-diex/')
on conflict (id) do update set site = excluded.site;
alter table qz_bot.ajustes enable row level security;

-- ---------------------------------------------------------------------
--  Ajudantes
-- ---------------------------------------------------------------------
create or replace function qz_bot.embed(titulo text, texto text, cor int, rota text default '')
returns jsonb language plpgsql stable security definer set search_path = qz_bot as $$
declare aj qz_bot.ajustes;
begin
  select * into aj from qz_bot.ajustes where id = 1;
  return jsonb_build_object('embeds', jsonb_build_array(jsonb_build_object(
    'title', left(titulo, 250),
    'url', aj.site || rota,
    'color', cor,
    'description', left(texto, 4000))));
end $$;

-- nick + foto do Discord da pessoa no topo do aviso
-- foto do Discord da pessoa: lida do próprio login (auth.users), que é
-- atualizado toda vez que ela entra com o Discord. A cópia em "perfis" pode
-- estar velha (alguém que trocou a foto e não entrou de novo no site),
-- e foto velha aparece quebrada no Discord.
create or replace function qz_bot.foto(p uuid) returns text
language sql stable security definer set search_path = public, auth as $$
  select case
    when coalesce(u.raw_user_meta_data->>'avatar_url', pf.avatar) like 'https://cdn.discordapp.com/%'
    then coalesce(u.raw_user_meta_data->>'avatar_url', pf.avatar) end
  from auth.users u left join public.perfis pf on pf.id = u.id
  where u.id = p;
$$;

create or replace function qz_bot.com_autor(msg jsonb, p uuid) returns jsonb
language plpgsql stable security definer set search_path = public, qz_bot as $$
declare pf public.perfis;
begin
  select * into pf from public.perfis where id = p;
  return jsonb_set(msg, '{embeds,0,author}', jsonb_strip_nulls(jsonb_build_object(
    'name', left(coalesce(pf.nick, 'Alguém'), 100),
    'icon_url', qz_bot.foto(p))));
end $$;

-- foto grande da pessoa no aviso (no canto do embed)
create or replace function qz_bot.com_foto(msg jsonb, p uuid) returns jsonb
language plpgsql stable security definer set search_path = public, qz_bot as $$
declare foto text;
begin
  foto := qz_bot.foto(p);
  if foto is null then return msg; end if;
  -- pede a versão de 256 px da foto
  foto := regexp_replace(foto, '\?.*$', '') || '?size=256';
  return jsonb_set(msg, '{embeds,0,thumbnail}', jsonb_build_object('url', foto));
end $$;

-- marca só aquela pessoa (nunca @everyone, mesmo se um nick tiver @)
create or replace function qz_bot.marcando(msg jsonb, p uuid) returns jsonb
language plpgsql stable security definer set search_path = public, qz_bot, auth as $$
declare
  did text;
begin
  if not (select marcar from qz_bot.ajustes where id = 1) then return msg; end if;
  -- o ID do Discord vem do próprio login (não depende de nada do site)
  select coalesce(raw_user_meta_data->>'provider_id', raw_user_meta_data->>'sub')
    into did from auth.users where id = p;
  if did is null or did !~ '^[0-9]{5,25}$' then return msg; end if;
  return msg || jsonb_build_object(
    'content', '<@' || did || '>',
    'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb, 'users', jsonb_build_array(did)));
end $$;

create or replace function qz_bot.sorteia(opcoes text[]) returns text
language sql volatile as $$
  select opcoes[1 + floor(random() * array_length(opcoes, 1))::int];
$$;

-- ---------------------------------------------------------------------
--  Envia uma mensagem pelo webhook
-- ---------------------------------------------------------------------
create or replace function qz_bot.enviar(corpo jsonb) returns void
language plpgsql security definer set search_path = public, qz_bot, extensions as $$
declare
  url text;
  aj  qz_bot.ajustes;
begin
  if corpo is null then return; end if;
  select * into aj from qz_bot.ajustes where id = 1;
  if aj is null or not aj.ligado then return; end if;
  select decrypted_secret into url from vault.decrypted_secrets
   where name = 'qz_discord_webhook' limit 1;
  if url is null
     or not (url like 'https://discord.com/api/webhooks/%'
          or url like 'https://discordapp.com/api/webhooks/%'
          or url like 'https://ptb.discord.com/api/webhooks/%'
          or url like 'https://canary.discord.com/api/webhooks/%') then
    raise notice 'Webhook do Discord não configurado (veja o topo do discord.sql)';
    return;
  end if;
  perform net.http_post(
    url     := url,
    -- o padrão é não marcar ninguém; "marcando" troca isso só pela pessoa certa
    body    := jsonb_build_object(
                 'username', 'Prova do DiEx',
                 'avatar_url', aj.site || 'img/icone-180.png',
                 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb)) || corpo,
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end $$;

-- ---------------------------------------------------------------------
--  Entregou / passou / reprovou
-- ---------------------------------------------------------------------
create or replace function qz_bot.qz_mudar_tentativa() returns trigger
language plpgsql security definer set search_path = public, qz_bot as $$
declare
  cfg    public.qz_config;
  placar text;
  obs    text;
begin
  begin
    select * into cfg from public.qz_config where id = 1;

    if tg_op = 'INSERT' then
      if (select avisar_entregas from qz_bot.ajustes where id = 1) then
        perform qz_bot.enviar(qz_bot.com_autor(qz_bot.embed(
          '📝 Prova entregue!',
          qz_bot.sorteia(array[
            'Mais uma prova na pilha de correção. Bora, ArthasEx.',
            'Entregou e saiu da sala sem olhar pra trás.',
            'Entregou. Agora é rezar.',
            'Prova na mesa do professor. O resultado sai quando ele terminar o café.'
          ]), 6719994), new.user_id));
      end if;
      return new;
    end if;

    -- só avisa quando o resultado muda para aprovado/reprovado
    if new.status = old.status or new.status = 'pendente' then return new; end if;

    placar := case when coalesce(new.nota_max, 0) > 0
                   then format(E'\n\n🎯 Tirou **%s de %s** pontos (acertou %s de %s).',
                               replace(to_char(new.nota, 'FM990.0'), '.', ','),
                               replace(to_char(new.nota_max, 'FM990.0'), '.', ','),
                               new.acertos, new.total)
                   when coalesce(new.total, 0) > 0
                   then format(E'\n\n🎯 Acertou **%s de %s** nas objetivas.', new.acertos, new.total)
                   else '' end;
    obs := case when new.comentario is not null
                then E'\n\n💬 ' || new.comentario else '' end;

    if new.status = 'aprovado' then
      perform qz_bot.enviar(qz_bot.marcando(qz_bot.com_foto(qz_bot.com_autor(qz_bot.embed(
        '✅ Passou na prova!',
        format('Ganhou o cargo **%s**. ', cfg.cargo) || qz_bot.sorteia(array[
          'Pode colocar no currículo.',
          'O DiEx tem um novo intelectual.',
          'Estudou? Colou? Nunca saberemos.',
          'Aprovado com louvor (o louvor é imaginário).'
        ]) || placar || obs, 4054148), new.user_id), new.user_id), new.user_id));
    else
      perform qz_bot.enviar(qz_bot.marcando(qz_bot.com_autor(qz_bot.embed(
        '❌ Reprovou!',
        qz_bot.sorteia(array[
          'Volte quando tiver estudado.',
          'O cargo olhou pra você e disse "hoje não".',
          'Recuperação em fevereiro.',
          'Faltou estudar. Faltou também acertar.',
          'Pelo menos o nome você escreveu certo.'
        ]) || placar || obs, 16734810), new.user_id), new.user_id));
    end if;
  exception when others then
    -- um problema no aviso nunca pode impedir a prova de ser salva
    raise warning 'Aviso do Discord falhou: %', sqlerrm;
  end;
  return new;
end $$;

drop trigger if exists qz_aviso_discord on public.qz_tentativas;
create trigger qz_aviso_discord
  after insert or update of status on public.qz_tentativas
  for each row execute function qz_bot.qz_mudar_tentativa();

-- ---------------------------------------------------------------------
--  Boletim: a nota de cada um num aviso só (botão no painel do admin)
--  Só entra quem já foi corrigido. Ninguém é marcado (sem ping).
-- ---------------------------------------------------------------------
create or replace function qz_bot.num(n numeric) returns text
language sql immutable as $$
  select replace(to_char(coalesce(n, 0), 'FM990.0'), '.', ',');
$$;

create or replace function qz_bot.boletim() returns jsonb
language plpgsql stable security definer set search_path = public, qz_bot as $$
declare
  cfg    public.qz_config;
  linhas text;
  n_ap   int;
  n_rep  int;
  media  numeric;
  maximo numeric;
begin
  select * into cfg from public.qz_config where id = 1;
  select string_agg(
           case r.pos when 1 then '🥇' when 2 then '🥈' when 3 then '🥉' else '`' || r.pos || 'º`' end
           || ' **' || replace(replace(r.nick, '*', ''), '_', '\_') || '** — '
           || qz_bot.num(r.nota) || ' de ' || qz_bot.num(r.nota_max)
           || case r.status when 'aprovado' then ' · ✅' else ' · ❌' end,
           E'\n' order by r.pos),
         count(*) filter (where r.status = 'aprovado'),
         count(*) filter (where r.status = 'reprovado'),
         avg(r.nota), max(r.nota_max)
    into linhas, n_ap, n_rep, media, maximo
    from (
      select coalesce(p.nick, 'Alguém') as nick, t.nota, t.nota_max, t.status,
             rank() over (order by coalesce(t.nota, 0) desc) as pos
        from public.qz_tentativas t
        left join public.perfis p on p.id = t.user_id
       where t.status <> 'pendente'
    ) r;
  if linhas is null then return null; end if;
  return jsonb_build_object('embeds', jsonb_build_array(jsonb_build_object(
    'title', left('📊 Boletim — ' || cfg.titulo, 250),
    'url', (select site from qz_bot.ajustes where id = 1),
    'color', 15250508,
    'description', left(linhas, 4000),
    'footer', jsonb_build_object('text',
      format('%s aprovado%s · %s reprovado%s · média %s de %s',
             n_ap, case when n_ap = 1 then '' else 's' end,
             n_rep, case when n_rep = 1 then '' else 's' end,
             qz_bot.num(round(media, 1)), qz_bot.num(maximo))))));
end $$;

-- o botão "Mandar boletim no Discord" chama esta (só o admin)
create or replace function public.qz_postar_notas() returns int
language plpgsql security definer set search_path = public, qz_bot as $$
declare
  msg jsonb;
  n   int;
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'qz_discord_webhook') then
    raise exception 'O link do webhook ainda não foi salvo (veja o topo do discord.sql).';
  end if;
  select count(*) into n from public.qz_tentativas where status <> 'pendente';
  if n = 0 then raise exception 'Ninguém foi corrigido ainda.'; end if;
  msg := qz_bot.boletim();
  perform qz_bot.enviar(msg);
  return n;
end $$;
revoke all on function public.qz_postar_notas() from public, anon;
grant execute on function public.qz_postar_notas() to authenticated;

-- ---------------------------------------------------------------------
--  Teste
-- ---------------------------------------------------------------------
create or replace function qz_bot.testar() returns text
language plpgsql security definer set search_path = public, qz_bot as $$
begin
  perform qz_bot.enviar(qz_bot.embed(
    '🧪 Teste do webhook',
    'Se você está lendo isso, a Prova do DiEx já consegue falar aqui. Ninguém foi reprovado (ainda).',
    15250508));
  return 'Mensagem de teste enviada (se o link estiver certo, aparece no canal em alguns segundos).';
end $$;

-- o botão "Testar webhook" do painel chama esta (só funciona para o admin)
create or replace function public.qz_testar_webhook() returns text
language plpgsql security definer set search_path = public, qz_bot as $$
begin
  if not eh_admin() then raise exception 'Só o admin pode fazer isso.'; end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'qz_discord_webhook') then
    raise exception 'O link do webhook ainda não foi salvo (veja o topo do discord.sql).';
  end if;
  return qz_bot.testar();
end $$;
revoke all on function public.qz_testar_webhook() from public, anon;
grant execute on function public.qz_testar_webhook() to authenticated;

select 'ok' as discord;
