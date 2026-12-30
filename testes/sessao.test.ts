import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ehIpInterno } from '../compartilhado/rede.ts';
import { definirSenha, garantirAdmin, gerarLink } from '../servidor/acessos.ts';
import { criarApp } from '../servidor/app.ts';
import { criarAuth } from '../servidor/auth.ts';
import { abrirBanco, type Banco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';

const ORIGEM = 'http://localhost:3000';
const ADMIN = 'admin@exemplo.test';
const COMUM = 'comum@exemplo.test';
const SENHA = 'senha-somente-de-teste';
const LOCAL = { tipo: 'gaveta', identificacao: 'Gaveta da sessão', linhas: 1, colunas: 2 };

let pasta: string;
let db: Banco;
let app: ReturnType<typeof criarApp>;
let ultimoIp = 0;

interface Opcoes {
  corpo?: unknown;
  cookie?: string;
  origem?: string;
  ip?: string;
  cabecalhos?: Record<string, string>;
}
/** Sem `Origin`, a não ser que o teste informe. */
async function pedir(metodo: string, rota: string, o: Opcoes = {}) {
  const resposta = await app.request(ORIGEM + rota, {
    method: metodo,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': o.ip ?? `10.5.0.${++ultimoIp % 250}`,
      ...(o.cookie && { cookie: o.cookie }),
      ...(o.origem !== undefined && { origin: o.origem }),
      ...o.cabecalhos,
    },
    body: metodo === 'GET' ? undefined : JSON.stringify(o.corpo ?? {}),
  });
  const texto = await resposta.text();
  let dados: any = texto; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    dados = JSON.parse(texto);
  } catch {
    // Resposta que não é JSON fica como texto.
  }
  return { status: resposta.status, dados, resposta };
}
async function novoCookie(email = ADMIN) {
  const r = await pedir('POST', '/api/auth/sign-in/email', { origem: ORIGEM, corpo: { email, password: SENHA } });
  assert.equal(r.status, 200, r.dados.erro);
  return { ...r, cookie: r.resposta.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ') };
}
const eu = (o: Opcoes) => pedir('GET', '/api/eu', o);

before(async () => {
  pasta = mkdtempSync(join(tmpdir(), 'gestao3d-app-'));
  const cfg = lerConfig({
    BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: ADMIN, APP_URL: ORIGEM, CONFIAR_PROXY: '1', DB_PATH: join(pasta, 'teste.sqlite'),
  });
  db = abrirBanco(cfg.banco);
  const auth = await criarAuth(cfg, db);
  garantirAdmin(db, ADMIN);
  db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES (?, 'usuario', '2026-01-01T00:00:00.000Z')").run(COMUM);
  app = criarApp(cfg, db, auth);
  for (const email of [ADMIN, COMUM]) {
    const { url } = await gerarLink(db, 'teste', cfg.appUrl, email);
    await definirSenha(db, auth, { token: url.split('/').at(-1)!, nome: 'Pessoa Teste', senha: SENHA });
  }
});
after(() => {
  db.close();
  rmSync(pasta, { recursive: true, force: true });
});

describe('sessão do navegador', () => {
  test('sair encerra só este aparelho; "todos" encerra os outros', async () => {
    const [um, dois, tres] = [(await novoCookie()).cookie, (await novoCookie()).cookie, (await novoCookie()).cookie];
    assert.equal((await pedir('POST', '/api/auth/sign-out', { cookie: um, origem: ORIGEM })).status, 200);
    assert.equal((await eu({ cookie: um })).status, 401);
    assert.equal((await eu({ cookie: dois })).status, 200);
    assert.equal((await pedir('POST', '/api/auth/revoke-sessions', { cookie: dois, origem: ORIGEM })).status, 200);
    for (const cookie of [dois, tres]) assert.equal((await eu({ cookie })).status, 401);
  });

  test('sessão vencida ou de pessoa removida é recusada', async () => {
    const { cookie } = await novoCookie();
    db.prepare("UPDATE session SET expiresAt = '2020-01-01T00:00:00.000Z' WHERE userId = (SELECT id FROM user WHERE email = ?)").run(ADMIN);
    assert.equal((await eu({ cookie })).status, 401);

    const comum = (await novoCookie(COMUM)).cookie;
    db.prepare('DELETE FROM autorizado WHERE email = ?').run(COMUM);
    assert.equal((await eu({ cookie: comum })).status, 401);
    db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES (?, 'usuario', '2026-01-01T00:00:00.000Z')").run(COMUM);
  });

  test('sem origem ou com outra, a gravação e o login são recusados', async () => {
    const { cookie } = await novoCookie();
    for (const origem of [undefined, '', 'https://mal.test', 'null']) {
      assert.equal((await pedir('POST', '/api/locais', { cookie, origem, corpo: LOCAL })).status, 403);
      assert.equal((await pedir('POST', '/api/auth/sign-in/email', { origem, corpo: { email: ADMIN, password: SENHA } })).status, 403);
    }
    const tipo = { 'content-type': 'text/plain' };
    assert.equal((await pedir('POST', '/api/locais', { cookie, origem: ORIGEM, corpo: LOCAL, cabecalhos: tipo })).status, 403);
    assert.equal((await pedir('OPTIONS', '/api/locais', { origem: 'https://mal.test' })).resposta.headers.get('access-control-allow-origin'), null);
  });

  test('não há mais login por token', async () => {
    const { cookie, resposta, dados } = await novoCookie();
    assert.equal(resposta.headers.get('set-auth-token'), null);
    assert.deepEqual(dados, { ok: true });
    const valor = decodeURIComponent(cookie.split('; ').find((c) => c.includes('session_token='))!.split('=').slice(1).join('='));
    const cabecalhos = { authorization: `Bearer ${valor}` };
    assert.equal((await eu({ cabecalhos })).status, 401);
    assert.equal((await pedir('POST', '/api/locais', { cookie, cabecalhos, corpo: LOCAL })).status, 403, 'não dispensa a origem');
    assert.notEqual((await pedir('POST', '/api/app/entrar', { origem: ORIGEM, corpo: { email: ADMIN, senha: SENHA } })).status, 200);
  });

  test('a miniatura é gravada, lida e exige login', async () => {
    const { cookie } = await novoCookie(COMUM);
    const { id } = (await pedir('POST', '/api/pecas', { cookie, origem: ORIGEM, corpo: { nome: 'Peça da sessão' } })).dados;
    const stl = Buffer.alloc(84 + 50, 7);
    stl.writeUInt32LE(1, 80);
    const enviado = await app.request(`${ORIGEM}/api/pecas/${id}/stl`, {
      method: 'POST',
      headers: { cookie, origin: ORIGEM, 'content-type': 'application/octet-stream', 'x-nome-arquivo': 'peca.stl', 'content-length': String(stl.length) },
      body: new Uint8Array(stl),
    });
    assert.equal(enviado.status, 200);
    const png = Buffer.alloc(40);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    png.writeUInt32BE(280, 16);
    png.writeUInt32BE(210, 20);
    const imagem = `/api/pecas/${id}/miniatura`;
    assert.equal((await pedir('PUT', imagem, { cookie, origem: ORIGEM, corpo: { png: png.toString('base64'), stlBytes: stl.length } })).status, 200);
    assert.deepEqual(Buffer.from(await (await app.request(ORIGEM + imagem, { headers: { cookie } })).arrayBuffer()), png);
    assert.equal((await app.request(ORIGEM + imagem)).status, 401);
  });
});

test('a saúde informa só que está no ar', async () => {
  assert.deepEqual((await pedir('GET', '/api/saude')).dados, { ok: true });
});

test('só IP de rede interna, bem escrito, é aceito', () => {
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.10']) assert.ok(ehIpInterno(ip), ip);
  for (const ip of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '8.8.8.8', '10.0.0.256', '10.0.0', '10.0.0.01', '10.0.0.1.mal.test', 'localhost', '']) {
    assert.ok(!ehIpInterno(ip), ip);
  }
});
