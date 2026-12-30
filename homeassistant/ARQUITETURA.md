# Gestão 3D no Home Assistant OS: desenho

App local, instalado por pasta. O pacote é gerado no PC com as telas prontas e o aparelho só instala as dependências. O banco não muda de estrutura. `npm start` e `docker compose` continuam iguais.

## 1. Pastas e pacote
- **`homeassistant/gestao3d/`**, fonte: `config.modelo.yaml`, `Dockerfile`, `DOCS.md`, `README.md`, `CHANGELOG.md`, `icon.png` (128x128), `logo.png` (250x100), `translations/pt-BR.yaml`, `translations/en.yaml`.
- **`scripts/ha-pacote.ts`** (`npm run ha:pacote`): roda `npm run build` e monta a saída.
- **`gestao3d/`**, saída, versionada: é a pasta que a loja do Home Assistant lê, junto do `repository.yaml` da raiz. Fica fora do Docker e do ESLint e não é editada à mão.
- **Fonte não vira app:** ela se chama `config.modelo.yaml`. O Supervisor só procura `config.yaml`, `.yml` e `.json`; o script grava `config.yaml` apenas na saída.
- **Lista de permitidos**, sem regra de exclusão: `package.json`, `package-lock.json`, `servidor/**/*.ts`, `compartilhado/**/*.ts`, `dist/**` só com `.html .js .css .svg .png .ico .woff2 .webmanifest`, e os arquivos da fonte listados acima, um por um.
- Em `servidor`, `compartilhado` e `dist`, outra extensão, nome iniciado por ponto ou link simbólico **interrompe** o script com o nome do arquivo. Falta de arquivo obrigatório também.
- O script apaga e recria só `gestao3d`. A versão fica em `config.modelo.yaml`, sobe à mão e precisa ter o título `## <versão>` no `CHANGELOG.md`; senão, para. Sem versão nova, o Home Assistant oferece só "Reconstruir".
- Exporta `montarPacote(raiz: string, saida: string): string[]` (caminhos relativos copiados) para os testes. O build e a chamada ficam sob `import.meta.main`.

## 2. `config.modelo.yaml`
```yaml
name: Gestão 3D
version: "1.3.2"
slug: gestao3d
description: Estoque de filamentos e custo de impressão 3D
arch: [aarch64, amd64]
startup: application
boot: auto
init: true
ports:
  3000/tcp: 3000
ingress: true
ingress_port: 8099
ingress_stream: true
panel_icon: mdi:printer-3d-nozzle
panel_title: Gestão 3D
panel_admin: false
homeassistant_api: true
auth_api: true
watchdog: "http://[HOST]:[PORT:3000]/api/saude"
map:
  - type: app_config
    read_only: false
backup: cold
backup_exclude: ["copias/*", "importar/*"]
options:
  importar_banco: false
schema:
  admin_email: email?
  endereco: url
  segredo: password?
  importar_banco: bool
```
`endereco` fica sem padrão: o Home Assistant exige o preenchimento antes de iniciar. `admin_email` é opcional: vazio, o proprietário assume a conta do único administrador do banco; com mais de um, o app para e pede o e-mail. `ports_description` não entra; o texto da porta vem de `network` nas traduções. Não pedir `hassio_api`, `host_network`, `privileged` nem `share`. Em `backup_exclude`: o backup já leva o banco, e 7 cópias o multiplicariam por 8. Nunca usar `*.sqlite`, que tiraria o banco do backup. Conferir o padrão no aparelho (critério 19); se não casar, o único efeito é um backup maior.

| Chave | pt-BR: nome / descrição | en: name / description |
|---|---|---|
| `admin_email` | E-mail do administrador (opcional) / Só é preciso ao trazer um banco com mais de um administrador. | Administrator email (optional) / Only needed when importing a database with more than one administrator. |
| `endereco` | Endereço de acesso / IP do Home Assistant com a porta, como http://192.168.0.10:3000. Fixe o IP no roteador. | Access address / Home Assistant IP with the port, such as http://192.168.0.10:3000. Reserve the IP in your router. |
| `segredo` | Segredo (opcional) / Só para trazer os dados do computador: o valor de BETTER_AUTH_SECRET. Depois do primeiro início, pode apagar. Vazio: o sistema cria um. | Secret (optional) / Only when bringing data from your computer: the BETTER_AUTH_SECRET value. It can be cleared after the first start. Empty: one is created. |
| `importar_banco` | Esperar o banco para importar / Sem banco, o sistema só inicia depois que a cópia estiver na pasta importar. Nunca substitui um banco existente. | Wait for a database to import / With no database, it only starts once the copy is in the importar folder. Never replaces an existing database. |
| `network: 3000/tcp` | Telas. Se mudar a porta, mude também o Endereço de acesso. | Web interface. If you change the port, also change the Access address. |

## 3. `Dockerfile` do pacote
```dockerfile
FROM node:26.X.Y-slim@sha256:DIGEST_DO_INDICE
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY servidor ./servidor
COPY compartilhado ./compartilhado
COPY dist ./dist
RUN chmod -R a+rX /app/servidor /app/compartilhado /app/dist
EXPOSE 3000
HEALTHCHECK --start-period=30s --timeout=5s CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/saude').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "servidor/ha.ts"]
```
- O backend troca `26.X.Y` e o digest pelo resultado de `docker buildx imagetools inspect node:26-slim`. Usar o digest do **índice**, que serve amd64 e arm64, e não o de uma arquitetura.
- Sem `USER`: só o root lê `/data/options.json`. O próprio processo passa para `node` (1000:1000) antes de abrir a porta e o banco. O código em `/app` é do root, e o processo não consegue alterá-lo.
- Sem script de shell: evita problema de fim de linha do Windows e mantém um processo só, que recebe o SIGTERM pelo `init`.

## 4. Início
- `servidor/iniciar.ts`: o conteúdo atual de `index.ts`, como `iniciar(cfg: Config, aoAbrir?: (db: Banco) => Promise<void>)`. `aoAbrir` roda depois de `criarAuth` e `garantirAdmin` e antes de `serve`. `servidor/index.ts`: só `iniciar(lerConfig())` com o `try/catch` atual.
- `servidor/homeassistant.ts`: funções testáveis, que recebem as pastas por parâmetro. `servidor/ha.ts`: entrada, com a ordem abaixo.

`Config` ganha `homeAssistant: { pastaCopias: string } | null`. `lerConfig` sempre devolve `null`; só `ha.ts` preenche. Assim nenhum `.env` liga esse modo.

**Como root** (nada é interpretado, só o `options.json`):
1. Apagar `SUPERVISOR_TOKEN` e `HASSIO_TOKEN` de `process.env`. Exigir `getuid() === 0`.
2. Abrir `/data/options.json` com `O_NOFOLLOW`; exigir arquivo comum de até 64 KB; validar com Zod.
3. Criar, se faltarem, `/data/gestao3d`, `/config/copias` e `/config/importar`. Abrir cada uma com `O_DIRECTORY | O_NOFOLLOW` e usar `fchown` 1000:1000 e `fchmod` 0700 no descritor. `/data` e `/config` continuam do root: assim o processo não troca `options.json` nem as pastas por links.
4. Entregar ao `node` só estes arquivos, se existirem: em `/data/gestao3d`, `gestao3d.sqlite`, `-wal`, `-shm`, `segredo` e `link-criado`; em `/config/importar`, os `*.sqlite`, só quando ainda não há banco. Abrir com `O_NOFOLLOW | O_NONBLOCK`, exigir arquivo comum e `nlink === 1`, e usar `fchown`. **Nunca `chown -R`.** Cobre backup restaurado e arquivo enviado pelo Samba.
5. `setgroups([1000])`, `setgid(1000)`, `setuid(1000)`, nesta ordem. Conferir `getuid`, `geteuid`, `getgid` e `getgroups`; se algum diferir, parar. Depois `umask(0o077)` e `HOME=/home/node`.

**Como node:**
6. Importar o banco, se for o caso (item 7).
7. Resolver o segredo (item 5).
8. `lerConfig` com objeto próprio, sem herdar o ambiente: `APP_URL=endereco`, `ADMIN_EMAIL`, `BETTER_AUTH_SECRET`, `HOST=0.0.0.0`, `PORT=3000`, `DB_PATH=/data/gestao3d/gestao3d.sqlite`, `CONFIAR_PROXY=0`. Acrescentar `homeAssistant: { pastaCopias: '/config/copias' }`.
9. `iniciar(cfg, aoAbrir)`, em que `aoAbrir` avisa sobre os dados da Bambu (item 5) e cuida do link (item 6).

Qualquer falha escreve só a mensagem no Registro e sai com código 1. Erro inesperado de arquivo mostra o código (`EACCES`, `ENOSPC`) e o caminho, nunca o conteúdo.

| Situação | Mensagem |
|---|---|
| `options.json` ausente ou ilegível | Não foi possível ler as opções do app. Salve a Configuração e inicie de novo. |
| `admin_email` | Opção "E-mail do administrador": informe um e-mail válido, ou deixe vazio. |
| `endereco` | Opção "Endereço de acesso": use http:// com o IP do Home Assistant na rede interna e a porta, como http://192.168.0.10:3000. |
| `segredo` com 1 a 31 caracteres | Opção "Segredo": use 32 caracteres ou mais, ou deixe vazio. |
| Pasta ou arquivo é link ou de outro tipo | "<caminho>" não é um arquivo ou uma pasta comum. Remova e inicie de novo. |
| Não largou o root | O sistema não conseguiu deixar de ser root e não foi iniciado. |

`endereco` aceita só `http:`, IP aprovado por `ehIpInterno`, sem usuário, caminho, busca ou `#` (barra final é aceita). Todos os erros de opção saem juntos.

**Endereço diferente:** o botão "Abrir interface web" usa o nome aberto no navegador, como `homeassistant.local`, e o login por ele seria recusado pela conferência de origem. Em `app.ts`, logo antes de `serveStatic` e só com `cfg.homeAssistant`, um GET ou HEAD cujo host difira do de `cfg.appUrl` recebe 302 para `cfg.appUrl + '/'`, com `Cache-Control: no-store`. `/api/*` não redireciona. O destino é fixo, sem dado do pedido.

## 5. Segredo
Arquivo `/data/gestao3d/segredo`, 0600, do `node`, gravado por temporário e `rename`.

| Opção | Arquivo | Resultado |
|---|---|---|
| Preenchida | Ausente ou igual | Usa a opção e guarda |
| Preenchida | Diferente | Usa a opção, substitui e avisa: "O segredo mudou: todos precisam entrar de novo." |
| Vazia | Existe | Usa o arquivo. Apagar a opção não muda nada |
| Vazia | Ausente | Gera `randomBytes(48)` em base64url e guarda |

O valor nunca vai para o Registro. Senhas continuam valendo com outro segredo. Nova função em `conexoes.ts`, `contarSegredosIlegiveis(db, segredo): number`, conta `local_codigo` e `nuvem_acesso` preenchidos que `decifrar` não abre. Se maior que zero, o sistema abre e avisa: "Os dados de acesso da impressora Bambu foram gravados com outro segredo e precisarão ser informados de novo." Vale também para segredo errado na importação.

## 6. Primeira senha e novo link
Em `aoAbrir`, com `gerarLink(db, 'Home Assistant', ...)`. Funções novas em `acessos.ts`: `temSenha(db, email)` (conta `credential` com `password`) e `linkValidoAte(db, email)`.
1. `novo_link` ligado e sem `/data/gestao3d/link-criado`: gera, mostra e só então cria o marcador. Avisa: "Desligue a opção Criar novo link de senha."
2. `novo_link` ligado e com o marcador: não gera; repete o aviso e explica que, para outro link, é preciso desligar, iniciar, ligar e iniciar.
3. `novo_link` desligado: apaga o marcador. Se o administrador não tem senha e não há link válido, gera e mostra. Se há link válido, diz até quando ele vale e como pedir outro.

Assim, reiniciar não gera links. **Risco aceito:** o Registro guarda o link. Ele vale 24 horas e uma vez, só abre na rede interna, e um link novo cancela o anterior. O `DOCS.md` pede para usá-lo logo e não publicar o Registro antes disso.

## 7. Importação
Lugar: `/config/importar`, vista na rede como `\\homeassistant\addon_configs\local_gestao3d\importar` (em versões novas o compartilhamento pode se chamar `app_configs`). Aceita **um** arquivo `.sqlite` com qualquer nome, para não exigir renomear a cópia do Admin.

| Banco em `/data` | Arquivo | `importar_banco` | Resultado |
|---|---|---|---|
| Existe | Tanto faz | Tanto faz | Abre o banco atual. Com arquivo ou opção ligada, avisa: "Já existe um banco: a importação foi ignorada e nada mudou." |
| Não | Um | Tanto faz | Importa |
| Não | Nenhum | Ligada | Para, sem criar banco: "Coloque a cópia do banco na pasta importar e inicie de novo." |
| Não | Nenhum | Desligada | Começa vazio |
| Não | Dois ou mais | Tanto faz | Para: "Deixe só um arquivo .sqlite na pasta importar." |
| Não, mas há `-wal` ou `-shm` | Tanto faz | Tanto faz | Para: "O arquivo do banco sumiu, mas há restos dele em /data. Restaure um backup." |

A opção existe porque a pasta só aparece depois do primeiro início, que sem ela já criaria um banco vazio. Fluxo do dono: ligar a opção, iniciar (para e cria a pasta), copiar o arquivo, iniciar.

Passos, já como `node`:
1. Abrir a origem com `O_NOFOLLOW`; exigir arquivo comum e espaço livre de tamanho + 100 MB. Recusar se houver `-wal`, `-shm` ou `-journal` ao lado.
2. Conferir o cabeçalho `SQLite format 3\0` e os bytes 18 e 19 iguais a 1. Valor 2 é um banco em WAL, copiado em uso, que pode ter perdido gravações: "Este arquivo é o banco em uso, e não uma cópia. Gere a cópia em Admin > Cópia do banco de dados."
3. Apagar restos `importacao.sqlite*` e copiar para `/data/gestao3d/importacao.sqlite` com criação exclusiva. Se o tamanho ou a data da origem mudar durante a cópia: "O arquivo ainda está sendo enviado. Aguarde e inicie de novo."
4. No temporário, recusar visões e tabelas virtuais e apagar todos os gatilhos, que `abrirBanco` recria: um gatilho plantado poderia devolver o acesso de alguém removido. Depois, somente leitura: `quick_check(1)` igual a `ok`; `foreign_key_check` sem linhas; tabelas `autorizado, link_acesso, local, filamento, movimentacao, auditoria, configuracao, copia, user, session, account, verification`; nenhum filamento com soma de `delta_g` negativa. Falha: "O arquivo não é uma cópia válida do Gestão 3D: <motivo>. Nada foi importado."
5. No temporário, com gravação: apagar `session`, `verification`, `link_acesso` e a linha de `copia` (aponta para uma pasta do Windows). `abrirBanco` atualiza a estrutura; `auditar` registra "Importou o banco". Fechar e exigir que `-wal` e `-shm` tenham sumido.
6. `fsync` do arquivo, `rename` para `gestao3d.sqlite` e `fsync` da pasta. Só aqui passa a existir um banco: antes, qualquer falha apaga o temporário e para. Não há mescla nem substituição.
7. Renomear a origem para `<nome>.importado`. Se falhar, só avisa. O `DOCS.md` manda apagá-la depois de conferir, porque contém as contas. O Registro mostra a quantidade de rolos, movimentações, peças e acessos e o saldo total em gramas, sem nomes nem e-mails.

## 8. Cópia do Admin em `/config/copias`
O root cria a pasta com dono `node` e 0700 (item 4). O Samba do Home Assistant grava como root e a lê.

| Rota | Permissão | Mudança |
|---|---|---|
| `GET /api/admin/copia` | Admin | No Home Assistant, traz `homeAssistant: { pasta: '/config/copias' }` e `onedrive` e `google` nulos. Fora dele, o campo não existe |
| `PUT /api/admin/copia` | Admin | Mesma entrada. No Home Assistant, exige `destino: 'local'` e `pasta` igual a `/config/copias`; senão, 400: "No Home Assistant, a cópia fica em /config/copias. Informe esta pasta." |
| `POST /api/admin/copia/agora` | Admin | Igual |

- Em `respostas.ts`, dentro de `Copia`: `homeAssistant?: { pasta: string }`, a única pasta aceita, ausente nos outros casos.
- `DadosCopia` não muda.
- Em `copia.ts`, um último parâmetro opcional `pastaHa?: string` em `lerCopia`, `salvarCopia`, `copiarAgora`, `copiarSeVencida` e `agendarCopias`. Sem ele, tudo fica como hoje. Com ele, não procura nuvens, exige que `realpath` da pasta seja ela mesma e usa "Home Assistant" na auditoria. Pasta ausente: "A pasta de cópias não está disponível. Reinicie o app."
- Tela, com `copia.homeAssistant`: sem as três opções nem o campo Pasta; envia `destino: 'local'` e `pasta: copia.homeAssistant.pasta`. Mostra a pasta em texto que quebra linha em 320 px. Nota: "O banco em uso fica no Home Assistant e entra no backup dele. Esta cópia leva estoque, histórico, arquivos 3D e contas, e fica no mesmo aparelho: guarde uma também fora dele." Quando copiar, cópias guardadas e botões não mudam.

## 9. Rede
Ajuste pequeno: dentro do contêiner só aparece o IP interno do Docker, e a proteção que recusa o próprio servidor como impressora não conheceria o IP do Home Assistant. Em `iniciar.ts`, com `cfg.homeAssistant`, montar `{ ...REAIS, enderecosProprios: () => [...REAIS.enderecosProprios(), new URL(cfg.appUrl).hostname] }` e passar a `criarNuvem`, a `criarAcompanhamento` e, em `Bambu.enderecosProprios`, a `criarApp`. A saída para a impressora usa a rede padrão do app; não precisa de `host_network`.

Nesse modo, a rede interna do Supervisor, 172.30.32.0/23, também é recusada como endereço de impressora (`enderecosDoHa`).

## 9.1 Barra lateral (versão 1.1.0)
O mesmo servidor atende também a porta 8099, que não é publicada. Tudo está em `servidor/painel.ts`; `doPainel` reconhece o pedido pela porta local do soquete.
- **Quem entra:** só 172.30.32.2, o Supervisor. Os cabeçalhos dele valem por isso, e só nessa porta.
- **Exibição dentro do painel:** `frame-ancestors 'self'` e `SAMEORIGIN` só na 8099. Na 3000 continua proibida.
- **Origem das gravações:** o nome em `Origin` precisa ser o de `X-Forwarded-Host`, porque o Home Assistant pode ser aberto por vários endereços.
- **Sessão:** login do Gestão 3D. O cookie recebe o caminho do app (`X-Forwarded-Prefix` ou `X-Ingress-Path`), porque o endereço é dividido com outros apps, um nome próprio (`painel.`), para não se confundir com o da porta 3000 no mesmo IP, e `Secure` se o painel estiver em https.
- **Limite de tentativas:** pelo último endereço de `X-Forwarded-For`, escrito pelo Home Assistant.
- **Arquivo 3D:** o Supervisor lê inteiros, até 16 MB, os pedidos que não são POST. As telas do navegador enviam em POST, com `ingress_stream`.
- **Telas:** endereços relativos (`base: './'` e `api/...`), iguais nos dois acessos.

## 9.2 Usuários do Home Assistant (versão 1.2.0)
Substitui o login próprio, o link da senha (itens 4 e 6) e a sessão do painel (item 9.1). Tudo está em `servidor/usuarios-ha.ts`.
- **Permissões:** `homeassistant_api` e `auth_api`. `ha.ts` lê `SUPERVISOR_TOKEN`, apaga-o do ambiente e o entrega só a `criarContas`.
- **Lista:** `config/auth/list` em `ws://supervisor/core/websocket`, com os avisos `user_added`, `user_updated` e `user_removed`. Contas internas e inativas ficam de fora.
- **Banco:** `usuario_ha` liga o id do Home Assistant ao e-mail interno, `<id>@ha.invalid`, que nunca aparece nas telas. `autorizado`, `user` e `account` são atualizados na mesma transação. Quem sai fica inativo em `usuario_ha`, para a auditoria mostrar o nome.
- **Painel:** a pessoa vem de `X-Remote-User-Id`. As rotas de login não existem nele; a conferência de origem continua.
- **Porta 3000:** o campo `email` traz o nome de usuário, trocado pelo e-mail interno. A senha guardada é só a marca `ha:<usuário>`, e quem confere é `http://supervisor/auth`. Falha dele dá 503.
- **Fora do Home Assistant** nada muda, e a marca `ha:` nunca é aceita como senha.

## 10. Divisão do trabalho
**Backend:** `servidor/{ha,homeassistant,iniciar,index,config,copia,acessos,app}.ts`, `servidor/bambu/conexoes.ts`, `compartilhado/respostas.ts`, `scripts/ha-pacote.ts`, `homeassistant/gestao3d/{config.modelo.yaml,Dockerfile}`, `package.json` (só o script `ha:pacote`), `.gitignore`, `.dockerignore`, `eslint.config.js` (só acrescentar `pacote-ha`; no `.dockerignore`, também `homeassistant`), `testes/{homeassistant,ha-pacote,copia}.test.ts`. Começar pelo campo de `respostas.ts`.

**Frontend:** `tela/CopiaBanco.tsx`, `homeassistant/gestao3d/{DOCS,README,CHANGELOG}.md`, `translations/*.yaml`, `icon.png` e `logo.png` (a partir de `public/icone.svg`), `README.md` da raiz (seção "Home Assistant"). `tela/estilo.css` só se faltar uma classe. O `CHANGELOG.md` começa com `## 1.0.0`.

Testes. De 1 a 7, automáticos, em pastas temporárias; rodam no Windows, onde `O_NOFOLLOW` e `O_DIRECTORY` não existem (usar `?? 0`) e o `fsync` de pasta é pulado:
1. Opções: válidas; cada erro da tabela; `https`, nome, IP público e caminho recusados; chave desconhecida ignorada.
2. Segredo: as quatro linhas da tabela; valor ausente do que foi escrito no Registro; contagem dos dados Bambu com o segredo certo e com outro.
3. Link: primeiro início, reinício sem novo link, vencido, administrador com senha, `novo_link` ligado por dois inícios, desligar e religar; link usado uma vez só.
4. Importação: cópia feita por `copiarAgora` preserva contagens, saldos, histórico, usuários e arquivo 3D; `copia`, sessões e links apagados; banco existente intacto byte a byte; texto qualquer, arquivo truncado, WAL, sem tabela, saldo negativo e dois arquivos dão erro sem deixar banco nem temporário; resto de importação interrompida é limpo.
5. Cópia: resposta com e sem o campo; destino ou pasta diferente dá 400; usuário comum recebe 403; testes atuais sem mudança.
6. App: host diferente redireciona só no Home Assistant e nunca em `/api`; `X-Forwarded-For` forjado não muda o limite.
7. Pacote: conteúdo igual à lista; `.env` e `dados/` fictícios na raiz não entram; arquivo estranho em `servidor` interrompe; fonte sem `config.yaml`; versão sem título no `CHANGELOG.md` interrompe.
8. No Docker do PC (testador), com volumes em `/data` e `/config`: constrói em amd64; arm64 por emulação, se disponível; `/api/saude` responde; `/proc/1` ou o filho do `init` com uid, gid e grupos 1000; `options.json` root 0600; link simbólico e link físico plantados são recusados; reiniciar e recriar mantém banco e segredo; `docker stop` encerra sem forçar.

## 11. Riscos e alternativas descartadas
| Risco | Tratamento |
|---|---|
| IP do Home Assistant muda | Fixar no roteador; ajustar `endereco` |
| Senha passa sem cifra na rede (HTTP) | Já aceito no projeto; não abrir a porta no roteador |
| Todos os aparelhos podem aparecer com o mesmo IP do Docker e dividir o limite | Só se confere no aparelho (critério 18). Nunca ligar `CONFIAR_PROXY` para contornar |
| Restaurar um backup do Home Assistant pode apagar `copias`, que não está nele | `DOCS.md`: levar as cópias para fora antes |
| O backup leva banco e segredo juntos, e quem administra o Home Assistant lê os dados | `DOCS.md`: usar backup criptografado e avisar |
| Dois servidores lendo a mesma impressora | Desligar o do PC depois de conferir os totais |
| `app_config` exige Supervisor atual | `DOCS.md`: atualizar o Home Assistant antes |

Alternativas descartadas:
- **Só ingress, sem a porta 3000:** a porta permite abrir pelo endereço direto. **Atalho que só abre a porta 3000:** exige um clique a mais e não funciona fora de casa.
- **Imagem em registro ou repositório de apps:** depende de push. **Compilar as telas no aparelho:** lento e leva dependências de desenvolvimento.
- **`USER node` no Dockerfile:** não lê `options.json`. **`gosu` ou `su-exec`:** outra dependência; o Node já troca de usuário.
- **IP pela API do Supervisor:** exige mais permissão para poupar um campo. **`/share`:** visível a outros apps e exige outro mapeamento.
- **Botão para importar:** substituir o banco em uso é arriscado, e a migração acontece uma vez. **Link a cada início:** cancelaria o link em uso.
