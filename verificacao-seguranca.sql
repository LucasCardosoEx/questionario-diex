-- =====================================================================
--  VERIFICAÇÃO DE SEGURANÇA — ProvEx (SÓ LEITURA: não altera nada)
--  Mesmo esquema do DiEx Awards. Roda no Supabase do Amigo Oculto.
--  Supabase → SQL Editor → New query → cole tudo.
--  O editor só mostra o resultado da ÚLTIMA consulta, então rode um bloco
--  por vez: selecione o bloco com o mouse e aperte Run (ou Ctrl+Enter).
--  Me mande um print de cada resultado.
-- =====================================================================

-- 1) Por onde as contas entraram. O certo é aparecer só "discord".
--    Se aparecer "email", "phone" ou "anonymous", alguém criou conta sem Discord:
--    desligue esses logins em Authentication → Sign In / Providers.
--    (Na prova essas contas já são barradas pelo banco, mas nos outros sites não.)
select coalesce(raw_app_meta_data->>'provider', '?') as login_por, count(*) as contas
from auth.users group by 1 order by 2 desc;

-- 2) Quem é admin. O certo é UMA linha só, com o seu nick.
select a.user_id, p.nick, u.raw_user_meta_data->>'full_name' as nome_no_discord
from public.admins a
left join public.perfis p on p.id = a.user_id
left join auth.users u on u.id = a.user_id;

-- 3) Tabelas da prova com a segurança (RLS) DESLIGADA. O certo é voltar vazio.
select tablename from pg_tables
where schemaname = 'public' and tablename like 'qz\_%' and not rowsecurity;

-- 4) Permissões de escrita direta nas tabelas da prova. O certo é voltar vazio
--    (tudo que grava passa pelas funções, que conferem as regras).
select grantee, table_name, privilege_type from information_schema.role_table_grants
where grantee in ('anon', 'authenticated') and table_schema = 'public'
  and table_name like 'qz\_%'
  and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');

-- 5) Funções da prova que qualquer um (sem login) poderia chamar. O certo é voltar vazio.
select routine_name, grantee from information_schema.routine_privileges
where routine_schema = 'public' and routine_name like 'qz\_%'
  and grantee in ('anon', 'PUBLIC');

-- 6) Funções internas que nem logado pode chamar. O certo é aparecer as 4 com "false".
select p.proname as funcao,
       has_function_privilege('authenticated', p.oid, 'execute') as logado_pode_chamar
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('qz_contar', 'qz_imagem_ok', 'qz_video_ok')
union all
select 'qz_minha_correcao (gabarito, não pode existir)', count(*) > 0
from pg_proc where proname = 'qz_minha_correcao';

-- 7) Gabarito: quem consegue ler. O certo é uma regra só, que exige eh_admin().
select policyname as regra, cmd as acao, roles as quem, qual as condicao
from pg_policies where schemaname = 'public' and tablename = 'qz_gabarito';

-- 8) Todas as regras de acesso da prova, para conferência.
select tablename as tabela, policyname as regra, cmd as acao, roles as quem,
       qual as condicao, with_check as condicao_escrita
from pg_policies
where (schemaname = 'public' and tablename like 'qz\_%')
   or (schemaname = 'storage' and policyname like 'qz %')
order by tablename, cmd;

-- 9) Pastas de imagens e vídeos. O certo é: as duas públicas para ler,
--    imagens até 1 MB (webp/jpeg) e vídeos até 25 MB (mp4).
select id, public, file_size_limit, allowed_mime_types
from storage.buckets where id in ('qz-imagens', 'qz-videos');

-- 10) Arquivos na pasta que nenhuma pergunta usa (sobras). Pode apagar no
--     Storage se quiser; não é falha de segurança, só espaço.
with usados as (
  select imagem as c from public.qz_perguntas where imagem is not null
  union select video from public.qz_perguntas where video is not null
  union select jsonb_array_elements_text(opcoes_img) from public.qz_perguntas
)
select o.bucket_id, o.name, o.created_at
from storage.objects o
where o.bucket_id in ('qz-imagens', 'qz-videos')
  and o.name not in (select c from usados where c is not null)
order by o.created_at;

-- 11) Provas com nota visível antes da correção (vazaria a nota). O certo é voltar vazio.
select t.user_id, p.nick, t.nota, t.acertos
from public.qz_tentativas t left join public.perfis p on p.id = t.user_id
where t.status = 'pendente' and (t.nota is not null or t.acertos is not null);

-- 12) Respostas inválidas (índice de alternativa que não existe). O certo é voltar vazio.
select t.user_id, q.enunciado, t.respostas ->> q.id::text as resposta
from public.qz_tentativas t
join public.qz_perguntas q on q.tipo = 'multipla' and t.respostas ? q.id::text
where jsonb_typeof(t.respostas -> q.id::text) <> 'number'
   or (t.respostas ->> q.id::text)::int >= jsonb_array_length(q.opcoes);

-- 13) Webhook configurado e ligado (o link em si não aparece).
select exists (select 1 from vault.secrets where name = 'qz_discord_webhook') as link_salvo,
       (select ligado from qz_bot.ajustes where id = 1) as avisos_ligados,
       (select avisar_entregas from qz_bot.ajustes where id = 1) as avisa_entregas,
       (select marcar from qz_bot.ajustes where id = 1) as marca_a_pessoa;

-- 14) Tempo real. O certo é aparecer qz_config, qz_fazendo, qz_perguntas e qz_tentativas
--     (e nunca qz_gabarito).
select tablename from pg_publication_tables
where pubname = 'supabase_realtime' and tablename like 'qz\_%' order by 1;

-- 15) Estado atual da prova.
select c.titulo, c.cargo, c.aberto,
       (select count(*) from public.qz_perguntas) as perguntas,
       (select count(*) from public.qz_tentativas) as entregues,
       (select count(*) from public.qz_tentativas where status = 'pendente') as para_corrigir,
       (select count(*) from public.qz_fazendo where visto_em > now() - interval '75 seconds') as fazendo_agora
from public.qz_config c where c.id = 1;
