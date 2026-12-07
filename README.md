# Prova do DiEx

Questionário casual da comunidade DiEx, com cara de Google Forms. A galera entra com o Discord, responde (múltipla escolha e discursivas), o admin corrige no painel e decide quem passa. Passou: ganha o cargo no servidor (colocado à mão) e o webhook avisa no canal, marcando a pessoa.

Usa o mesmo projeto do Supabase do [Amigo Oculto](https://github.com/LucasCardosoEx/amigo-oculto-diex) (login, perfis e admin de lá). Tudo da prova tem prefixo `qz_`.

## Instalar

1. Supabase do Amigo Oculto → SQL Editor → rode `setup.sql`.
2. Rode `discord.sql` e depois, numa query separada (sem salvar):
   `select vault.create_secret('LINK_DO_WEBHOOK', 'qz_discord_webhook');`
3. Authentication → URL Configuration → Redirect URLs: adicione `https://lucascardosoex.github.io/questionario-diex/`.
4. Settings → Pages do repositório: publicar a branch `main`.

## Conferir a segurança

`verificacao-seguranca.sql` só lê, não muda nada (mesmo esquema do DiEx Awards). Rode bloco por bloco no SQL Editor; cada bloco diz qual é o resultado certo.

Se um dia o banco mudar de projeto (unificação), troque o endereço do Supabase em `js/config.js` e na linha `Content-Security-Policy` do `index.html`.
