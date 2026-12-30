# Gestão 3D no Home Assistant OS

## Antes de começar
1. Atualize o Home Assistant. Versões antigas não têm a pasta própria do app.
2. No roteador, reserve o IP do Home Assistant, para ele não mudar.
3. Para trazer dados ou pegar as cópias, instale o app oficial Samba (Samba share) e defina usuário e senha nele.

Em versões antigas, "Apps" aparece como "Add-ons" ou "Complementos". As pastas de rede também mudam de nome:

| Nome atual | Nome antigo |
|---|---|
| `\\homeassistant\app_configs` | `\\homeassistant\addon_configs` |

Use a que aparecer no seu. Se nenhuma aparecer, libere-a na configuração do Samba. Se `\\homeassistant` não abrir, use o IP, como `\\192.168.0.10`.

## Instalar
1. No Home Assistant, abra Configurações > Apps e entre na loja de apps.
2. No menu de três pontos, escolha "Repositórios".
3. Cole `https://github.com/adonayrn/HA-Gestao3D` e adicione.
4. Abra "Gestão 3D" na loja. Se ele não aparecer, recarregue a página.
5. Toque em Instalar e aguarde. O aparelho monta o app e precisa de internet; pode levar alguns minutos.
6. **Não inicie ainda.** Preencha a aba Configuração e salve.

Depois, siga só um caminho:
- **Começar do zero:** inicie o app e vá para "Usuários".
- **Usar os dados do computador:** vá para "Trazer os dados do computador".
- **Já usava o app copiado pela pasta `local_apps`:** vá para "Passar da pasta para a loja".

## Opções
- **E-mail do administrador (opcional):** pode ficar vazio, porque o administrador é o do Home Assistant. Só é preciso se os dados do computador tiverem mais de um administrador: informe o e-mail que o proprietário do Home Assistant usava lá. Não serve para entrar.
- **Endereço de acesso:** `http://`, o IP do Home Assistant e a porta, como `http://192.168.0.10:3000`. Não use nome, como homeassistant.local, nem `https://`.
- **Segredo (opcional):** só para trazer os dados do computador. Vazio, o sistema cria um. Ele fica guardado depois do primeiro início, e a opção pode ser apagada. Trocar o segredo faz todos entrarem de novo, e a impressora Bambu pede os dados de acesso outra vez.
- **Esperar o banco para importar:** sem banco, o app para e espera a cópia, em vez de começar vazio. Nunca substitui um banco existente.
- **Porta 3000:** se mudar a porta em Rede, mude também o Endereço de acesso.

Depois de mudar uma opção, salve e reinicie o app.

## Usuários
O Gestão 3D não tem usuários próprios. Ele usa os do Home Assistant, em Configurações > Pessoas:
- **Pessoa nova** passa a existir aqui em alguns segundos.
- **Administrador** do Home Assistant é administrador aqui. Se deixar de ser lá, deixa de ser aqui.
- **Pessoa removida ou desativada** perde o acesso na hora. O que ela registrou continua no histórico.

Pela barra lateral, o sistema abre direto. Pela porta 3000, entre com o usuário e a senha do Home Assistant. Quem não tem usuário e senha nele só entra pela barra lateral.

Se o Home Assistant estiver parado, valem os usuários já conhecidos.

Cuidados:
- A porta 3000 confere usuário e senha, mas não a verificação em duas etapas do Home Assistant.
- Trocar a senha no Home Assistant não encerra quem já entrou pela porta 3000, por até 7 dias sem uso. Para encerrar, a pessoa usa Sair > "Sair também dos outros aparelhos".
- Para ler os usuários, o app tem acesso de administrador no Home Assistant.

## Trazer os dados do computador
A importação só acontece quando o app ainda não tem banco. Não use os dois sistemas ao mesmo tempo: o que for gravado no computador depois da cópia não chega ao Home Assistant.

### 1. Preparar o app
1. Se o sistema do computador tem mais de um administrador, informe na Configuração o e-mail que o proprietário do Home Assistant usa lá. Com um só, deixe vazio.
2. Informe o Endereço de acesso com o IP do Home Assistant.
3. Ligue "Esperar o banco para importar".
4. Preencha o Segredo, como explicado abaixo, e salve.
5. Deixe a opção Watchdog do app desligada por enquanto.
6. Inicie o app. Ele cria a pasta `importar` e para, com um aviso no Registro. É o esperado.

### Onde achar o segredo
Ele é o valor de `BETTER_AUTH_SECRET`, no arquivo `.env` da pasta do projeto. Para copiar sem mostrar na tela, abra o PowerShell nessa pasta e rode:

```powershell
(((Select-String -Path .env -Pattern '^\s*BETTER_AUTH_SECRET\s*=').Line -split '=', 2)[1]).Trim().Trim('"''') | Set-Clipboard
```

1. Cole no campo Segredo e salve.
2. Copie outro texto qualquer, para tirar o segredo da área de transferência. Se usa o histórico (Windows + V), apague-o de lá também.

Não envie o segredo a ninguém, nem em foto da tela ou pedido de ajuda. Sem ele, o estoque é importado do mesmo jeito, mas a impressora Bambu pede os dados de acesso de novo.

### 2. Gerar a cópia e parar o computador
1. No sistema do computador, anote a quantidade de rolos e o total em gramas ou quilos.
2. Abra Admin > Cópia do banco de dados.
3. Escolha "Este computador", informe uma pasta que já existe e salve.
4. Clique em "Copiar agora" e espere aparecer a hora da última cópia.
5. **Pare o sistema do computador logo em seguida:** no terminal dele, aperte Ctrl + C. No Docker, rode `docker compose stop`.

Não apague nem mude a pasta `dados` do computador. Ela é a sua volta, se algo der errado.

### 3. Importar
1. Abra `\\homeassistant\app_configs`, a pasta que termina em `_gestao3d` e, nela, `importar`.
2. Copie para lá o arquivo `gestao3d-....sqlite` mais novo. Deixe só ele na pasta.
3. Espere o envio terminar e inicie o app.
4. Abra a aba Registro. Ela mostra a quantidade de rolos, movimentações, peças e acessos, quantos são de administrador, e o saldo total em gramas.

Use a cópia feita no Admin. O arquivo da pasta `dados` é o banco em uso e é recusado.

### 4. Conferir
1. Abra o sistema pela barra lateral. As contas do computador não entram mais: valem as do Home Assistant.
2. Compare os totais com os que você anotou.
3. Confira alguns rolos, o histórico, um arquivo do Acervo STL e a lista de acessos em Admin.
4. Desligue "Esperar o banco para importar" e apague o Segredo da Configuração. Salve e reinicie.
5. Apague o arquivo `.importado` da pasta `importar`: ele contém as contas.
6. Em Admin > Cópia do banco de dados, escolha quando copiar e salve. A agenda do computador não vem na importação.
7. Na aba Informações do app, ligue o Watchdog, para ele voltar sozinho se parar de responder.

O proprietário do Home Assistant assume a conta do administrador. As outras contas do computador saem, e o que elas registraram continua no histórico.

Só depois de conferir tudo, e com uma cópia guardada em outro lugar, decida o que fazer com o banco do computador. Não inicie mais o sistema dele.

### Se começou vazio sem querer
O app não importa por cima de um banco. Se ainda não gravou nada nele:
1. Desinstale o app. Isso apaga o banco dele.
2. Instale de novo e siga esta seção desde o começo.

## Passar da pasta para a loja
Para o Home Assistant, o app copiado por `local_apps` e o da loja são dois apps, cada um com os seus dados. Se ainda não gravou nada no antigo, desinstale-o e instale o da loja.

Se já gravou:
1. Faça um backup do app antigo.
2. Nele, abra Admin > Cópia do banco de dados e clique em "Copiar agora". Se o botão não estiver disponível, escolha antes quando copiar e salve.
3. Na aba Informações do app antigo, desligue o Watchdog e "Iniciar na inicialização", e pare o app. Os dois usam a porta 3000.
4. Instale o da loja, preencha o Endereço de acesso, ligue "Esperar o banco para importar" e inicie. Ele cria a pasta `importar` e para. É o esperado.
5. Em `\\homeassistant\app_configs`, copie o arquivo mais novo de `local_gestao3d\copias` para a pasta `importar` do app novo, a outra que termina em `_gestao3d`.
6. Inicie o app novo e compare os totais, como em "Conferir".
7. Desligue "Esperar o banco para importar", escolha de novo a agenda da cópia e ligue "Mostrar na barra lateral".
8. A impressora Bambu pede os dados de acesso de novo.

Só desinstale o app antigo depois de conferir tudo: desinstalar apaga os dados dele. Depois, apague a pasta `gestao3d` de `local_apps`.

## Atalho na barra lateral
1. No Home Assistant, abra Configurações > Apps > Gestão 3D.
2. Na aba Informações, ligue "Mostrar na barra lateral".
3. Toque em "Gestão 3D" na barra lateral. O sistema abre dentro do Home Assistant, sem outro login.

O atalho aparece para todas as pessoas que usam o Home Assistant, e todas entram. Ele funciona onde o Home Assistant funcionar, inclusive fora de casa, se você já o acessa de fora.

Cuidados:
- Se você acessa o Home Assistant de fora de casa, use HTTPS e ligue a verificação em duas etapas dele.
- Instale só apps de confiança. Os apps que abrem dentro do Home Assistant dividem o mesmo endereço, e um app malicioso poderia agir no Gestão 3D em seu nome.
- Na barra lateral não há Sair: vale quem está no Home Assistant.

## Impressora Bambu Lab
1. Pare o sistema do computador, para dois servidores não lerem a mesma impressora.
2. Abra Impressoras > Editar > "Conexão com a impressora".
3. Use "Testar conexão".
4. Se o sistema pedir os dados de novo, informe-os. Isso acontece quando o segredo é outro.

Na conexão pela rede local, o Home Assistant precisa alcançar o IP da impressora. Reserve esse IP no roteador.

## Cópias
1. Abra Admin > Cópia do banco de dados.
2. Escolha quando copiar e quantas guardar, e salve.
3. Clique em "Copiar agora" para fazer a primeira.
4. Pegue os arquivos na pasta `copias`, dentro da pasta de `\\homeassistant\app_configs` que termina em `_gestao3d`.
5. Guarde uma cópia fora do Home Assistant, em lugar que só pessoas de confiança acessem.

As cópias ficam no mesmo aparelho: se ele estragar, elas se perdem junto.

Quem entra no Samba, e outros apps com acesso às pastas de apps, consegue ler o que está em `copias` e `importar`, inclusive e-mails e senhas cifradas. Use uma senha forte no Samba e apague da pasta `importar` o que já foi usado.

## Backup do Home Assistant
O backup do Home Assistant leva o banco e o segredo. O app para por alguns instantes durante o backup e volta sozinho. As pastas `copias` e `importar` ficam de fora.

1. Use backup criptografado: quem abrir um sem cifra tem acesso aos dados e às contas.
2. Guarde a chave de criptografia fora do Home Assistant. Sem ela, o backup não abre.
3. Mantenha um backup fora do aparelho.
4. **Antes de restaurar, leve as cópias da pasta `copias` para outro lugar:** a restauração pode apagá-las.

Quem administra o Home Assistant consegue ler os dados do app.

## Atualizar
1. Faça um backup do app.
2. Abra o app e toque em Atualizar. Se o aviso não aparecer, use "Verificar atualizações" na loja de apps.

**Não desinstale para atualizar:** desinstalar apaga o banco.

## Voltar ao computador
1. No Admin do Home Assistant, clique em "Copiar agora".
2. Pare o app e desligue "Iniciar na inicialização".
3. Copie o arquivo mais novo da pasta `copias` para o computador.
4. Siga "Restaurar uma cópia" no `README.md` do projeto.
5. Inicie o sistema do computador. As contas do Home Assistant não entram nele: rode `npm run link-acesso` para criar a senha do administrador e remova em Admin as que não usar.
6. Em Admin > Cópia do banco de dados, escolha outra vez a pasta do computador.

Se nada foi gravado no Home Assistant, basta parar o app e iniciar o sistema do computador: o banco dele continua lá. Se o segredo dos dois for diferente, a impressora Bambu pede os dados de acesso de novo.

## Limitações
- **HTTP na rede interna:** a senha e os dados passam sem cifra. Use só em rede de confiança e nunca abra a porta 3000 no roteador. Fora de casa, use uma VPN.
- **Sem login com Google:** ele não aceita IP.
- **Login da porta 3000:** vale 7 dias em cada aparelho.
- **Só um endereço na porta 3000:** outro nome, como homeassistant.local, leva ao Endereço de acesso.

## Se não iniciar
Abra a aba Registro: a mensagem diz o que corrigir.
