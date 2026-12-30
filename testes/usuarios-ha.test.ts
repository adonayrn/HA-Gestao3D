// Usuários do Home Assistant: cópia da lista, login pela porta 3000 e a conversa com ele, em um servidor simulado.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test, type TestContext } from 'node:test';
import { definirSenha, garantirAdmin, gerarLink } from '../servidor/acessos.ts';
import { criarApp } from '../servidor/app.ts';
import { criarAuth } from '../servidor/auth.ts';
import { abrirBanco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';
import { adminAnterior, criarContas, gravarUsuarios, lerLista } from '../servidor/usuarios-ha.ts';

const ADMIN = 'admin@exemplo.test';
const URL_APP = 'http://192.168.0.10:3000';
const SENHA = 'senha-somente-de-teste';
const TOKEN = 'token-somente-de-teste';

const pessoa = (id: string, extra: object = {}) => ({
  id, username: id, name: `Pessoa ${id}`, is_owner: false, is_active: true, system_generated: false, local_only: false,
  group_ids: ['system-users'], credentials: [], ...extra,
});
const DONA = pessoa('dona', { is_owner: true, group_ids: ['system-admin'] });

async function preparar(t: TestContext) {
  const pasta = mkdtempSync(join(tmpdir(), 'gestao3d-usuarios-'));
  const cfg = lerConfig({ BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: ADMIN, APP_URL: URL_APP, DB_PATH: join(pasta, 't.sqlite') });
  const db = abrirBanco(cfg.banco);
  const semHa = await criarAuth(cfg, db);
  t.after(() => {
    db.close();
    rmSync(pasta, { recursive: true, force: true });
  });
  const acessos = () => db.prepare('SELECT email, papel FROM autorizado ORDER BY email').all().map((l) => `${l.email} ${l.papel}`);
  const gravar = (...lista: object[]) => gravarUsuarios(db, lerLista(lista), ADMIN);
  return { cfg, db, semHa, acessos, gravar };
}

describe('lista do Home Assistant', () => {
  test('ficam só as pessoas ativas; proprietário e grupo de administradores são admin', () => {
    const lista = lerLista([
      DONA,
      pessoa('chefe', { group_ids: ['system-admin'] }),
      pessoa('comum', { username: ' Comum ', name: '' }),
      pessoa('leitor', { group_ids: ['system-read-only'], username: null }),
      pessoa('inativa', { is_active: false }),
      pessoa('supervisor', { system_generated: true, group_ids: ['system-admin'] }),
    ]);
    assert.deepEqual(lista.map((u) => [u.id, u.login, u.papel, u.dono]), [
      ['dona', 'dona', 'admin', true], ['chefe', 'chefe', 'admin', false], ['comum', 'comum', 'usuario', false], ['leitor', '', 'usuario', false],
    ]);
    assert.equal(lista[2]!.nome, 'Comum');
  });

  test('resposta vazia, sem administrador ou em outro formato é recusada', () => {
    for (const ruim of [[], [pessoa('comum')], null, {}, [{ id: 'x' }], [pessoa("a'; --", { is_owner: true })]]) assert.throws(() => lerLista(ruim));
  });
});

describe('cópia dos usuários', () => {
  test('inclui, muda o perfil, remove e devolve o acesso com a mesma conta', async (t) => {
    const { db, acessos, gravar } = await preparar(t);
    await gravar(DONA, pessoa('ana'));
    assert.deepEqual(acessos(), [`${ADMIN} admin`, 'ana@ha.invalid usuario']);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM user').get()!.n, 2, 'a conta existe antes do primeiro acesso');

    await gravar(DONA, pessoa('ana', { group_ids: ['system-admin'] }));
    assert.deepEqual(acessos(), [`${ADMIN} admin`, 'ana@ha.invalid admin']);
    await gravar(DONA, pessoa('ana', { is_active: false }));
    assert.deepEqual(acessos(), [`${ADMIN} admin`]);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM account').get()!.n, 1);
    await gravar(DONA, pessoa('ana'));
    assert.deepEqual(acessos(), [`${ADMIN} admin`, 'ana@ha.invalid usuario']);

    const total = () => db.prepare('SELECT COUNT(*) n FROM auditoria').get()!.n;
    const antes = total();
    await gravar(DONA, pessoa('ana'));
    assert.equal(total(), antes, 'sem mudança, nada é registrado');
  });

  test('o proprietário assume a conta do administrador; as outras contas antigas saem', async (t) => {
    const { cfg, db, semHa, acessos, gravar } = await preparar(t);
    garantirAdmin(db, ADMIN);
    db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES ('antiga@exemplo.test', 'admin', '2026-01-01')").run();
    for (const email of [ADMIN, 'antiga@exemplo.test']) {
      const { url } = await gerarLink(db, 'teste', cfg.appUrl, email);
      await definirSenha(db, semHa, { token: url.split('/').at(-1)!, nome: 'Antiga', senha: SENHA });
    }
    const id = db.prepare('SELECT id FROM user WHERE email = ?').get(ADMIN)!.id;
    await gravar(DONA);
    assert.deepEqual(acessos(), [`${ADMIN} admin`]);
    assert.deepEqual({ ...db.prepare('SELECT id, name FROM user').get() }, { id, name: 'Pessoa dona' });

    // Outra pessoa vira proprietária: não herda a conta da primeira.
    await gravar(pessoa('nova', { is_owner: true }), pessoa('dona'));
    assert.deepEqual(acessos(), [`${ADMIN} usuario`, 'nova@ha.invalid admin']);
  });
});

describe('sem o e-mail do administrador', () => {
  const autorizar = (db: Awaited<ReturnType<typeof preparar>>['db'], email: string, papel: string) =>
    db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES (?, ?, '2026-01-01')").run(email, papel);

  test('banco novo: o proprietário entra como administrador, com conta própria', async (t) => {
    const { db, acessos } = await preparar(t);
    assert.equal(adminAnterior(db), '');
    await gravarUsuarios(db, lerLista([DONA, pessoa('ana')]), '');
    assert.deepEqual(acessos(), ['ana@ha.invalid usuario', 'dona@ha.invalid admin']);
  });

  test('banco trazido com um administrador: o proprietário assume a conta dele', async (t) => {
    const { db, acessos } = await preparar(t);
    garantirAdmin(db, ADMIN);
    autorizar(db, 'outra@exemplo.test', 'usuario');
    assert.equal(adminAnterior(db), ADMIN);
    await gravarUsuarios(db, lerLista([DONA]), adminAnterior(db));
    assert.deepEqual(acessos(), [`${ADMIN} admin`]);
    // Nos próximos inícios, a conta já é dele, mesmo com outros administradores.
    await gravarUsuarios(db, lerLista([DONA, pessoa('chefe', { group_ids: ['system-admin'] })]), adminAnterior(db));
    assert.deepEqual(acessos(), [`${ADMIN} admin`, 'chefe@ha.invalid admin']);
    assert.equal(adminAnterior(db), '');
  });

  test('banco trazido com mais de um administrador: pede o e-mail e não mexe em nada', async (t) => {
    const { db, acessos } = await preparar(t);
    garantirAdmin(db, ADMIN);
    autorizar(db, 'outro@exemplo.test', 'admin');
    assert.throws(() => adminAnterior(db), /mais de um administrador/);
    assert.equal(acessos().length, 2);
  });
});

describe('login pela porta 3000', () => {
  const entrar = (app: ReturnType<typeof criarApp>, email: string, senha: string, ip: string) =>
    app.request(`${URL_APP}/api/auth/sign-in/email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: URL_APP },
      body: JSON.stringify({ email, password: senha }),
    }, { incoming: { socket: { localPort: 3000, remoteAddress: ip } } });

  const cookieDe = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  async function comLogin(t: TestContext) {
    const base = await preparar(t);
    const pedidos: string[] = [];
    const estado = { fora: false, lista: [DONA, pessoa('ana')] as object[] };
    const contas = {
      async conferirSenha(login: string, senha: string) {
        pedidos.push(login);
        if (estado.fora) throw new Error('fora do ar');
        return senha === SENHA;
      },
      sincronizar: () => (estado.fora ? Promise.reject(new Error('fora do ar')) : base.gravar(...estado.lista)),
    };
    const auth = await criarAuth(base.cfg, base.db, contas);
    const app = criarApp({ ...base.cfg, homeAssistant: { pastaCopias: 'x', portaPainel: 8099 } }, base.db, auth, undefined, contas);
    return { ...base, app, estado, pedidos };
  }

  test('usuário e senha do Home Assistant entram', async (t) => {
    const { app, pedidos } = await comLogin(t);
    const r = await entrar(app, ' Ana ', SENHA, '10.1.0.1');
    assert.equal(r.status, 200, 'pessoa nova é procurada na hora');
    const eu = await app.request(`${URL_APP}/api/eu`, { headers: { cookie: cookieDe(r) } });
    assert.deepEqual(await eu.json(), { nome: 'Pessoa ana', email: 'ana@ha.invalid', papel: 'usuario', homeAssistant: true, painel: false });
    assert.equal((await entrar(app, 'dona', SENHA, '10.1.0.2')).status, 200);
    assert.deepEqual(pedidos, ['ana', 'dona']);
  });

  test('senha errada, pessoa desconhecida e e-mail interno são recusados do mesmo jeito', async (t) => {
    const { app } = await comLogin(t);
    const textos = new Set<string>();
    for (const [i, [login, senha]] of ([['ana', 'errada'], ['ninguem', SENHA], ['ana@ha.invalid', SENHA], [ADMIN, SENHA]] as const).entries()) {
      const r = await entrar(app, login, senha, `10.2.0.${i}`);
      assert.equal(r.status, 401, login);
      textos.add(await r.text());
    }
    assert.equal(textos.size, 1);
  });

  test('sem resposta do Home Assistant, avisa em vez de culpar a senha', async (t) => {
    const { app, estado, gravar } = await comLogin(t);
    t.mock.method(console, 'error', () => {});
    await gravar(...estado.lista);
    estado.fora = true;
    for (const login of ['ana', 'outra']) {
      const r = await entrar(app, login, SENHA, '10.3.0.1');
      assert.equal(r.status, 503, login);
      assert.match(await r.text(), /Home Assistant não respondeu/);
    }
  });

  test('a senha antiga do sistema não vale, e a marca do Home Assistant não vale fora dele', async (t) => {
    const { cfg, db, semHa, app, gravar } = await comLogin(t);
    await gravar(DONA, pessoa('ana'));
    const fora = criarApp(cfg, db, semHa);
    assert.equal((await entrar(fora, ADMIN, SENHA, '10.4.0.1')).status, 401);
    const hash = await (await semHa.$context).password.hash('outra-senha-de-teste');
    db.prepare("UPDATE account SET password = ? WHERE userId = (SELECT id FROM user WHERE email = 'ana@ha.invalid')").run(hash);
    assert.equal((await entrar(app, 'ana', 'outra-senha-de-teste', '10.4.0.2')).status, 401);
  });

  test('os acessos só mudam no Home Assistant, e a lista não mostra o e-mail interno', async (t) => {
    const { app } = await comLogin(t);
    const cookie = cookieDe(await entrar(app, 'dona', SENHA, '10.5.0.1'));
    const pedir = (method: string, rota: string) =>
      app.request(URL_APP + rota, { method, headers: { cookie, origin: URL_APP, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    const lista = (await (await pedir('GET', '/api/admin/acessos')).json()) as { id: number; email: string; nome: string }[];
    assert.deepEqual(lista.map((a) => [a.nome, a.email]), [['Pessoa ana', 'ana'], ['Pessoa dona', 'dona']]);
    for (const [m, rota] of [['POST', ''], ['DELETE', `/${lista[0]!.id}`], ['POST', `/${lista[0]!.id}/link`]] as const) {
      assert.equal((await pedir(m, `/api/admin/acessos${rota}`)).status, 409, m + rota);
    }
    assert.equal((await pedir('POST', '/api/acesso/definir-senha')).status, 409);
    assert.doesNotMatch(await (await pedir('GET', '/api/admin/auditoria')).text(), /ha\.invalid/);
  });
});

/** Home Assistant simulado: o mínimo de WebSocket para textos curtos e a conferência de senha. */
async function homeAssistant(t: TestContext) {
  const estado = { lista: [DONA] as object[], leituras: 0, conexoes: new Set<Duplex>(), senhas: [] as string[] };
  const enviar = (s: Duplex, dados: object) => {
    const texto = Buffer.from(JSON.stringify(dados));
    const inicio = Buffer.alloc(texto.length < 126 ? 2 : 4);
    inicio[0] = 0x81;
    if (texto.length < 126) inicio[1] = texto.length;
    else {
      inicio[1] = 126;
      inicio.writeUInt16BE(texto.length, 2);
    }
    s.write(Buffer.concat([inicio, texto]));
  };
  const servidor = createServer(async (req, res) => {
    let corpo = '';
    for await (const parte of req) corpo += parte;
    estado.senhas.push(corpo);
    const certo = req.headers.authorization === `Bearer ${TOKEN}` && (JSON.parse(corpo) as { password: string }).password === SENHA;
    res.writeHead(certo ? 200 : 401).end('{}');
  });
  servidor.on('upgrade', (req, s: Duplex) => {
    const aceite = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    s.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${aceite}\r\n\r\n`);
    estado.conexoes.add(s);
    s.on('close', () => estado.conexoes.delete(s)).on('error', () => {});
    let resto = Buffer.alloc(0);
    s.on('data', (parte: Buffer) => {
      resto = Buffer.concat([resto, parte]);
      for (;;) {
        if (resto.length < 6) return;
        let [tam, i] = [resto[1]! & 127, 2];
        if (tam === 126) [tam, i] = [resto.readUInt16BE(2), 4];
        if (resto.length < i + 4 + tam) return;
        const mascara = resto.subarray(i, i + 4);
        const texto = Buffer.from(resto.subarray(i + 4, i + 4 + tam).map((b, n) => b ^ mascara[n % 4]!)).toString();
        const tipo = resto[0]! & 15;
        resto = resto.subarray(i + 4 + tam);
        if (tipo === 8) return void s.end(Buffer.from([0x88, 0]));
        const m = JSON.parse(texto) as { type: string; id: number; access_token?: string };
        if (m.type === 'auth') enviar(s, { type: m.access_token === TOKEN ? 'auth_ok' : 'auth_invalid' });
        else {
          const lista = m.type === 'config/auth/list';
          if (lista) estado.leituras++;
          enviar(s, { id: m.id, type: 'result', success: true, result: lista ? estado.lista : null });
        }
      }
    });
    enviar(s, { type: 'auth_required' });
  });
  await new Promise<void>((pronto) => servidor.listen(0, '127.0.0.1', pronto));
  const { port } = servidor.address() as AddressInfo;
  t.after(() => {
    estado.conexoes.forEach((s) => s.destroy());
    servidor.close();
  });
  return {
    estado,
    enderecos: { lista: `ws://127.0.0.1:${port}/`, senha: `http://127.0.0.1:${port}/auth` },
    avisar: () => estado.conexoes.forEach((s) => enviar(s, { id: 1, type: 'event', event: { event_type: 'user_added' } })),
    derrubar: () => estado.conexoes.forEach((s) => s.destroy()),
  };
}
async function ate(condicao: () => boolean, prazo = 8_000) {
  const fim = Date.now() + prazo;
  while (!condicao()) {
    if (Date.now() > fim) assert.fail('demorou demais');
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('conversa com o Home Assistant', () => {
  test('lê ao iniciar, acompanha pessoa nova e volta depois de uma queda', async (t) => {
    const { db, acessos } = await preparar(t);
    const ha = await homeAssistant(t);
    const avisos: string[] = [];
    for (const nivel of ['log', 'warn'] as const) t.mock.method(console, nivel, (m: string) => void avisos.push(m));
    const contas = criarContas(db, ADMIN, TOKEN, ha.enderecos);
    contas.iniciar();
    try {
      await ate(() => acessos().length === 1);
      // Como na criação real: primeiro sem nome de usuário, que só chega depois.
      ha.estado.lista = [DONA, pessoa('ana', { username: null })];
      ha.avisar();
      await ate(() => acessos().length === 2);
      ha.estado.lista = [DONA, pessoa('ana')];
      const login = () => db.prepare("SELECT login FROM usuario_ha WHERE id = 'ana'").get()!.login;
      assert.equal(login(), '');
      await ate(() => login() === 'ana');

      ha.estado.lista = [DONA];
      ha.derrubar();
      await ate(() => acessos().length === 1);
      assert.doesNotMatch(avisos.join(), new RegExp(TOKEN));
    } finally {
      await contas.parar();
    }
  });

  test('uma falha de leitura não tira o acesso de ninguém', async (t) => {
    const { db, acessos, gravar } = await preparar(t);
    const ha = await homeAssistant(t);
    await gravar(DONA, pessoa('ana'));
    ha.estado.lista = [];
    const contas = criarContas(db, ADMIN, TOKEN, ha.enderecos);
    await assert.rejects(contas.sincronizar(), /sem administrador/);
    await contas.parar();
    const semToken = criarContas(db, ADMIN, 'outro', ha.enderecos);
    await assert.rejects(semToken.sincronizar(), /Sem conexão/);
    await semToken.parar();
    assert.equal(acessos().length, 2);
  });

  test('confere a senha e separa recusa de falha', async (t) => {
    const { db } = await preparar(t);
    const ha = await homeAssistant(t);
    const contas = criarContas(db, ADMIN, TOKEN, ha.enderecos);
    assert.equal(await contas.conferirSenha('ana', SENHA), true);
    assert.equal(await contas.conferirSenha('ana', 'errada'), false);
    assert.deepEqual(JSON.parse(ha.estado.senhas[0]!), { username: 'ana', password: SENHA });
    const semServico = criarContas(db, ADMIN, TOKEN, { ...ha.enderecos, senha: 'http://127.0.0.1:1/auth' });
    await assert.rejects(semServico.conferirSenha('ana', SENHA));
  });
});
