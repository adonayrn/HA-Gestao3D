# Gestão 3D

Controle de filamentos de impressora 3D: preço, data, quantidade, loja, local de armazenamento, histórico e custo de impressão.

## Primeira vez
Precisa do Node 24 ou mais novo.

```powershell
npm install
npm run configurar -- voce@exemplo.com
npm run build
npm run link-acesso
npm start
```

1. `configurar` cria o `.env` com um segredo aleatório e o e-mail do administrador.
2. `link-acesso` mostra um link para você criar a senha. Vale por 24 horas e só uma vez.
3. Com o sistema aberto por `npm start`, abra o link.

Depois disso, use só `npm start` e abra http://localhost:3000. Após atualizar o código, rode `npm run build` de novo.

## Login com Google
1. Em https://console.cloud.google.com, crie um projeto.
2. Configure a tela de consentimento como "Externo". Enquanto ela estiver em teste, inclua os e-mails das pessoas como usuários de teste.
3. Em Credenciais, crie um "ID do cliente OAuth" do tipo "Aplicativo da Web".
4. Em URIs de redirecionamento autorizados, inclua `http://localhost:3000/api/auth/callback/google`.
5. Copie o ID e a chave secreta para `GOOGLE_CLIENT_ID` e `GOOGLE_CLIENT_SECRET` no `.env` e reinicie o sistema.

A pessoa também precisa estar autorizada no menu Admin.

## Impressora Bambu Lab
O sistema pode ler a impressora para mostrar a impressão ao vivo na Bancada e somar em "Usado" os gramas de cada impressão no rolo que está nela. Ele só lê: nunca inicia, para nem configura nada nela. O estoque só muda quando uma pessoa tira o rolo e confirma o total. Se faltar o rolo ou os gramas, o quadro pede para registrar o consumo da impressão.

Um administrador configura em Impressoras > Editar > "Conexão com a impressora" e usa "Testar conexão" para conferir.

- **Rede local:** informe o IP, o número de série e o código de acesso, que aparecem na tela da impressora. Ela e este computador precisam estar na mesma rede. Reserve o IP dela no roteador para ele não mudar. Faça a primeira conexão em uma rede de confiança: é nela que o sistema guarda o certificado da impressora. Se suspeitar de algo, troque o código de acesso na impressora.
- **Nuvem da Bambu:** conecte a conta com o código enviado ao e-mail. A senha nunca é pedida. O acesso vale cerca de 90 dias, não é oficial da Bambu e pode parar de funcionar. Contas com verificação em duas etapas não são aceitas.

Os gramas são a previsão do fatiador, não uma medição. Uma impressão que começa e termina com o sistema desligado não é acompanhada: registre o consumo dela à mão.

## Uso na rede interna
O sistema começa atendendo só este computador. Para abrir em outros aparelhos da mesma rede:
1. Reserve o IP deste computador no roteador, para ele não mudar.
2. Rode `npm run rede -- IP` (por exemplo, `npm run rede -- 192.168.0.10`) e reinicie o sistema.
3. Libere a porta 3000 no firewall do Windows, só para a rede Privada e a sub-rede local. No PowerShell como administrador:
   `New-NetFirewallRule -DisplayName "Gestao 3D" -Direction Inbound -Protocol TCP -LocalPort 3000 -Action Allow -Profile Private -RemoteAddress LocalSubnet`
4. Abra `http://IP:3000` em todos os aparelhos, inclusive neste computador.

Por HTTP, a senha e os dados passam sem cifra: quem estiver na mesma rede pode capturá-los. Use só em rede de confiança e nunca abra a porta 3000 no roteador. O login com Google fica desligado, porque ele não aceita IP. Para voltar, rode `npm run rede -- desligar` e reinicie.

## Uso pela internet
Publique em um endereço com HTTPS:
1. Use o `docker-compose.yml` com um proxy HTTPS na frente (Caddy, Nginx ou o da hospedagem).
2. No `.env`, troque `APP_URL` pelo endereço `https://` e use `CONFIAR_PROXY=1`. O proxy precisa enviar `X-Forwarded-For`, e a porta 3000 não pode ficar aberta na internet.
3. Inclua `https://seu-endereco/api/auth/callback/google` nos URIs do Google.

No Docker, o link do administrador sai com `docker compose exec gestao3d node scripts/link-acesso.ts`.

## Home Assistant
O sistema também roda no Home Assistant OS, e este repositório é uma loja de apps.

[![Adicionar o repositório ao Home Assistant](https://my.home-assistant.io/badges/supervisor_add_addon_repository.svg)](https://my.home-assistant.io/redirect/supervisor_add_addon_repository/?repository_url=https%3A%2F%2Fgithub.com%2Fadonayrn%2FHA-Gestao3D)

Ou, na loja de apps, abra o menu de três pontos > "Repositórios" e cole `https://github.com/adonayrn/HA-Gestao3D`. Depois, instale o "Gestão 3D".

Para publicar uma versão:
1. Aumente a `version` em `homeassistant/gestao3d/modelo-config.yaml` e acrescente o título dela no `CHANGELOG.md` da mesma pasta.
2. Rode `npm run ha:pacote`. Ele recria a pasta `gestao3d`, que é a lida pela loja. Não a edite à mão.
3. Envie tudo no mesmo commit.

Não use o sistema do computador e o do Home Assistant ao mesmo tempo: cada um tem o seu banco. Opções, importação dos dados, cópias, atualização e volta ao computador estão em `homeassistant/gestao3d/DOCS.md`.

## Backup
No menu Admin, em "Cópia do banco de dados", escolha onde guardar a cópia: outra pasta deste computador, OneDrive ou Google Drive. O sistema grava a cópia na pasta que o programa da nuvem sincroniza, e o programa faz o envio. Guarde também o `.env` em lugar seguro: ele não vai na cópia.

O código de acesso e o acesso à nuvem da Bambu vão na cópia cifrados com uma chave que vem do `BETTER_AUTH_SECRET`, do `.env`. Se restaurar a cópia com outro segredo, o sistema abre normalmente, mas as conexões com as impressoras pedem os dados de novo. O IP, o número de série e o e-mail mascarado vão sem cifra.

O banco em uso (`dados`) não pode ficar dentro de uma pasta sincronizada: a sincronização pode corromper o arquivo.

Na limpeza, o sistema apaga só arquivos com o nome `gestao3d-AAAA-MM-DD-HHMMSS.sqlite`. Para guardar uma cópia por mais tempo, mude o nome dela ou leve para outra pasta.

### Restaurar uma cópia
1. Pare o sistema.
2. Na pasta `dados`, mude o nome de `gestao3d.sqlite` para `gestao3d-antigo.sqlite`. Se existirem `gestao3d.sqlite-wal` e `gestao3d.sqlite-shm`, mude o nome deles do mesmo jeito (`gestao3d-antigo.sqlite-wal` e `gestao3d-antigo.sqlite-shm`).
3. Copie o arquivo escolhido para a pasta `dados` com o nome `gestao3d.sqlite`.
4. Inicie o sistema. Todos precisam entrar de novo, com a mesma senha de antes.

No Docker, os dados ficam no volume `dados`, e o OneDrive e o Google Drive do computador não são encontrados. Monte uma pasta no contêiner e escolha "Este computador".

## Desenvolvimento
Rode `npm run dev:servidor` e `npm run dev:tela` em dois terminais e abra http://localhost:5173. O retorno do login com Google só funciona em http://localhost:3000.

`npm run verificar` roda lint, tipos, testes e build.
