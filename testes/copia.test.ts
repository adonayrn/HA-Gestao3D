import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { criarApp } from '../servidor/app.ts';
import { type Auth, criarAuth } from '../servidor/auth.ts';
import { abrirBanco, type Banco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';
import { copiarAgora, copiarSeVencida, DadosCopia, lerCopia, salvarCopia } from '../servidor/copia.ts';

const autor = { nome: 'Teste', email: 'admin@exemplo.test' };
const NOME = /^gestao3d-.*\.sqlite$/;
const oneDriveAntes = process.env.OneDrive;
let raiz: string;
let db: Banco;
const caminho = (nome: string) => {
  const p = join(raiz, nome);
  mkdirSync(p, { recursive: true });
  return p;
};
const dados = (d: object) => DadosCopia.parse({ destino: 'local', frequencia: 'manual', manter: 2, ...d });
const copias = (pasta: string) => readdirSync(pasta).filter((n) => NOME.test(n));

before(async () => {
  raiz = realpathSync(mkdtempSync(join(tmpdir(), 'gestao3d-copia-')));
  const cfg = lerConfig({ BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: autor.email, DB_PATH: join(caminho('banco'), 'teste.sqlite') });
  db = abrirBanco(cfg.banco);
  await criarAuth(cfg, db);
  const hoje = new Date().toISOString();
  db.exec("INSERT INTO local (tipo, identificacao) VALUES ('gaveta', 'Gaveta da cópia')");
  db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)').run('u', 'T', autor.email, hoje, hoje);
  db.prepare('INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES (?, ?, ?, ?, ?, ?)').run('s', hoje, 'SESSAO-SECRETA', hoje, hoje, 'u');
  db.prepare('INSERT INTO account (id, accountId, providerId, userId, accessToken, password, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run('a', 'a', 'credential', 'u', 'CHAVE-SECRETA', 'senha-embaralhada', hoje, hoje);
});
after(() => {
  db.close();
  if (oneDriveAntes === undefined) delete process.env.OneDrive;
  else process.env.OneDrive = oneDriveAntes;
  rmSync(raiz, { recursive: true, force: true });
});

test('sem destino escolhido nada é copiado', async () => {
  await copiarSeVencida(db);
  await assert.rejects(copiarAgora(db, autor), /destino/);
});

test('destinos perigosos ou inexistentes são recusados', async () => {
  const ruins = ['\\\\servidor\\pasta', '//servidor/pasta', 'relativa', join(raiz, 'nao-existe'), join(raiz, 'banco'), resolve('public')];
  for (const pasta of ruins) await assert.rejects(salvarCopia(db, autor, dados({ pasta })), { name: 'Error' }, pasta);
  assert.equal(DadosCopia.safeParse({ destino: 'local', frequencia: 'dia', manter: 7 }).success, false);
  assert.equal((await lerCopia(db)).config, null);
});

test('a cópia abre sozinha, traz os dados e não leva sessões nem chaves', async () => {
  const pasta = caminho('destino');
  await salvarCopia(db, autor, dados({ pasta }));
  assert.equal(copias(pasta).length, 0);
  await copiarAgora(db, autor);
  const [arquivo] = copias(pasta);
  assert.deepEqual(readdirSync(pasta), [arquivo]);
  const conteudo = readFileSync(join(pasta, arquivo!));
  assert.ok(!conteudo.includes('SESSAO-SECRETA') && !conteudo.includes('CHAVE-SECRETA'));
  const copia = new DatabaseSync(join(pasta, arquivo!), { readOnly: true });
  assert.equal(copia.prepare('SELECT identificacao AS i FROM local').get()!.i, 'Gaveta da cópia');
  assert.equal(copia.prepare('SELECT password AS p FROM account').get()!.p, 'senha-embaralhada');
  copia.close();
  // O banco em uso não perde nada e a pasta dele fica limpa.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM session').get()!.n, 1);
  assert.ok(!readdirSync(join(raiz, 'banco')).some((n) => n.includes('.copia')));
  assert.equal((await lerCopia(db)).estado.arquivo, arquivo);
});

test('a limpeza guarda só as últimas e não toca em outros arquivos', async () => {
  const pasta = caminho('limpeza');
  const outros = ['gestao3d-antigo.sqlite', 'foto.jpg'];
  for (const n of [...outros, 'gestao3d-2020-01-01-080000.sqlite', 'gestao3d-2020-01-02-080000.sqlite']) writeFileSync(join(pasta, n), 'x');
  await salvarCopia(db, autor, dados({ pasta }));
  await copiarAgora(db, autor);
  const ficaram = readdirSync(pasta);
  assert.ok(outros.every((n) => ficaram.includes(n)));
  assert.ok(!ficaram.includes('gestao3d-2020-01-01-080000.sqlite'));
  assert.ok(ficaram.includes('gestao3d-2020-01-02-080000.sqlite'));
  assert.equal(ficaram.length, 4);
});

test('OneDrive usa a pasta sincronizada; a cópia diária só repete no dia seguinte', async () => {
  process.env.OneDrive = caminho('OneDrive');
  const pasta = join(process.env.OneDrive, 'Gestao3D');
  await salvarCopia(db, autor, dados({ destino: 'onedrive', frequencia: 'dia', manter: 7 }));
  assert.equal(copias(pasta).length, 1);
  const primeira = (await lerCopia(db)).estado.ultimaEm;
  await copiarSeVencida(db);
  assert.equal((await lerCopia(db)).estado.ultimaEm, primeira);
  await copiarSeVencida(db, new Date(Date.now() + 24 * 60 * 60_000));
  assert.notEqual((await lerCopia(db)).estado.ultimaEm, primeira);
});

test('a falha fica registrada sem apagar a data da última cópia boa', async () => {
  const pasta = caminho('some');
  await salvarCopia(db, autor, dados({ pasta }));
  await copiarAgora(db, autor);
  rmSync(pasta, { recursive: true });
  await assert.rejects(copiarAgora(db, autor), /não encontrada/);
  const { estado } = await lerCopia(db);
  assert.ok(estado.ultimaEm);
  assert.match(estado.erro!, /não encontrada/);
});

test('no Home Assistant, só a pasta do app é aceita e as nuvens não aparecem', async () => {
  const ORIGEM = 'http://192.168.0.10:3000';
  // No Windows, a pasta temporária pode vir com o nome curto, que não é o caminho real.
  const pasta = realpathSync.native(caminho('ha'));
  const cfg = lerConfig({ BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: autor.email, APP_URL: ORIGEM });
  db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES (?, 'admin', 'x'), ('comum@exemplo.test', 'usuario', 'x')").run(autor.email);
  /** O login em si é testado em api.test.ts. Aqui, o cookie é o e-mail. */
  const auth = {
    api: { getSession: ({ headers }: { headers: Headers }) => Promise.resolve({ user: { name: 'Pessoa', email: headers.get('cookie') } }) },
  } as unknown as Auth;
  const [noHa, fora] = [{ pastaCopias: pasta, portaPainel: 8099 }, null].map((homeAssistant) => criarApp({ ...cfg, homeAssistant }, db, auth));
  const chamar = async (app: typeof noHa, metodo: string, rota = '', corpo: object = {}, quem = autor.email) => {
    const r = await app!.request(`${ORIGEM}/api/admin/copia${rota}`, {
      method: metodo,
      headers: { origin: ORIGEM, 'content-type': 'application/json', cookie: quem },
      body: metodo === 'GET' ? undefined : JSON.stringify(corpo),
    });
    return { status: r.status, dados: (await r.json()) as Record<string, unknown> };
  };
  const certo = { destino: 'local', pasta, frequencia: 'manual', manter: 2 };

  for (const [metodo, rota] of [['GET', ''], ['PUT', ''], ['POST', '/agora']] as const) {
    assert.equal((await chamar(noHa, metodo, rota, certo, 'comum@exemplo.test')).status, 403, metodo);
  }
  for (const errado of [{ destino: 'onedrive' }, { destino: 'google', pasta: '' }, { pasta: caminho('outra') }]) {
    const r = await chamar(noHa, 'PUT', '', { ...certo, ...errado });
    assert.equal(r.status, 400);
    assert.equal(r.dados.erro, `No Home Assistant, a cópia fica em ${pasta}. Informe esta pasta.`);
  }
  assert.equal((await chamar(noHa, 'PUT', '', certo)).status, 200);
  assert.equal((await chamar(noHa, 'POST', '/agora')).status, 200);
  assert.equal(copias(pasta).length, 1);
  assert.equal(
    db.prepare("SELECT detalhe AS d FROM auditoria WHERE acao = 'Alterou a cópia do banco' ORDER BY id DESC LIMIT 1").get()!.d,
    `Home Assistant: ${pasta}`,
  );

  const { dados: lido } = await chamar(noHa, 'GET');
  assert.deepEqual(lido.homeAssistant, { pasta });
  assert.deepEqual([lido.onedrive, lido.google], [null, null]);
  assert.ok(!('homeAssistant' in (await chamar(fora, 'GET')).dados));

  rmSync(pasta, { recursive: true });
  const semPasta = await chamar(noHa, 'POST', '/agora');
  assert.equal(semPasta.status, 400);
  assert.equal(semPasta.dados.erro, 'A pasta de cópias não está disponível. Reinicie o app.');
});
