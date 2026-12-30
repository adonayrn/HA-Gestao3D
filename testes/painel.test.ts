// Barra lateral do Home Assistant: porta própria, atendida só pelo Supervisor.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { criarApp } from '../servidor/app.ts';
import { criarAuth } from '../servidor/auth.ts';
import { abrirBanco, type Banco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';
import { gravarUsuarios, type UsuarioHa } from '../servidor/usuarios-ha.ts';

const DIRETO = 'http://192.168.0.10:3000';
const PAINEL = 8099;
const SUPERVISOR = '172.30.32.2';
const PREFIXO = '/api/hassio_ingress/abc_DEF-123';
const ADMIN = 'admin@exemplo.test';
const COMUM = 'comum';
const PESSOAS: UsuarioHa[] = [
  { id: 'a1', nome: 'Dona', login: 'dona', papel: 'admin', dono: true },
  { id: 'c1', nome: 'Comum', login: COMUM, papel: 'usuario', dono: false },
];
const DONA = { 'x-remote-user-id': 'a1' };
const PESSOA = { 'x-remote-user-id': 'c1' };
const SENHA = 'senha-somente-de-teste';
const LOCAL = { tipo: 'gaveta', identificacao: 'Gaveta recusada', linhas: 1, colunas: 2 };
let ultimoLocal = 0;
/** Cada local gravado precisa de um nome próprio. */
const novoLocal = () => ({ ...LOCAL, identificacao: `Gaveta ${++ultimoLocal}` });

let pasta: string;
let db: Banco;
let app: ReturnType<typeof criarApp>;
let semHa: ReturnType<typeof criarApp>;
let ultimoIp = 0;
const novoIp = () => `10.8.${Math.floor(++ultimoIp / 250)}.${(ultimoIp % 250) + 1}`;

type Cabecalhos = Record<string, string | undefined>;
interface Opcoes {
  corpo?: unknown;
  bytes?: Uint8Array<ArrayBuffer>;
  porta?: number;
  ip?: string;
  cabecalhos?: Cabecalhos;
  em?: ReturnType<typeof criarApp>;
}

function pedir(metodo: string, rota: string, o: Opcoes = {}) {
  const headers = new Headers();
  const todos: Cabecalhos = { 'content-type': o.bytes ? 'application/octet-stream' : 'application/json', ...o.cabecalhos };
  for (const [nome, valor] of Object.entries(todos)) if (valor !== undefined) headers.set(nome, valor);
  if (o.bytes) headers.set('content-length', String(o.bytes.length));
  const body = metodo === 'GET' || metodo === 'HEAD' ? undefined : (o.bytes ?? JSON.stringify(o.corpo ?? {}));
  const env = { incoming: { socket: { localPort: o.porta ?? PAINEL, remoteAddress: o.ip ?? SUPERVISOR } } };
  return (o.em ?? app).request(DIRETO + rota, { method: metodo, headers, body }, env);
}
/** Os cabeçalhos que o Home Assistant escreve, mais o `Origin` do navegador. */
const doHa = (extra: Cabecalhos = {}): Cabecalhos => ({
  origin: 'http://homeassistant.local:8123',
  'x-forwarded-host': 'homeassistant.local:8123',
  'x-forwarded-proto': 'http',
  'x-forwarded-for': novoIp(),
  'x-ingress-path': PREFIXO,
  'x-forwarded-prefix': PREFIXO,
  ...extra,
});
const painel = (metodo: string, rota: string, extra: Cabecalhos = {}, corpo?: unknown) =>
  pedir(metodo, rota, { corpo, cabecalhos: doHa(extra) });
const direto = (metodo: string, rota: string, cabecalhos: Cabecalhos = {}, o: Opcoes = {}) =>
  pedir(metodo, rota, { ...o, porta: 3000, ip: o.ip ?? novoIp(), cabecalhos: { origin: DIRETO, ...cabecalhos } });

const LOGIN = '/api/auth/sign-in/email';
const conta = (email = 'dona', password = SENHA) => ({ email, password });
const parDe = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
async function cookieDireto(email = 'dona') {
  const r = await direto('POST', LOGIN, {}, { corpo: conta(email) });
  assert.equal(r.status, 200, await r.clone().text());
  return parDe(r);
}
const erroDe = async (r: Response) => ((await r.json()) as { erro: string }).erro;
const diretivas = (r: Response) => (r.headers.get('content-security-policy') ?? '').split(';').map((d) => d.trim());

before(async () => {
  pasta = mkdtempSync(join(tmpdir(), 'gestao3d-painel-'));
  const cfg = lerConfig({ BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: ADMIN, APP_URL: DIRETO, DB_PATH: join(pasta, 'teste.sqlite') });
  db = abrirBanco(cfg.banco);
  const contas = { conferirSenha: async (_: string, senha: string) => senha === SENHA, sincronizar: async () => {} };
  app = criarApp({ ...cfg, homeAssistant: { pastaCopias: join(pasta, 'copias'), portaPainel: PAINEL } }, db, await criarAuth(cfg, db, contas), undefined, contas);
  semHa = criarApp(cfg, db, await criarAuth(cfg, db));
  await gravarUsuarios(db, PESSOAS, ADMIN);
});
after(() => {
  db.close();
  rmSync(pasta, { recursive: true, force: true });
});

describe('quem entra pela porta do painel', () => {
  test('outro endereço recebe 403 em qualquer rota, mesmo com os cabeçalhos do Home Assistant', async () => {
    for (const ip of ['172.30.32.1', '172.30.32.3', '172.30.33.5', '192.168.0.20', '127.0.0.1', '::1', '::ffff:172.30.32.20', '']) {
      for (const rota of ['/', '/api/saude', '/api/opcoes-login', '/api/eu']) {
        const r = await pedir('GET', rota, { ip, cabecalhos: doHa({ 'x-forwarded-for': SUPERVISOR }) });
        assert.equal(r.status, 403, `${ip} ${rota}`);
        assert.equal(await erroDe(r), 'Abra pelo painel do Home Assistant.');
      }
      assert.equal((await pedir('POST', LOGIN, { ip, corpo: conta(), cabecalhos: doHa() })).status, 403, ip);
    }
  });

  test('o Supervisor passa, em IPv4 e em IPv4 dentro de IPv6', async () => {
    for (const ip of [SUPERVISOR, `::ffff:${SUPERVISOR}`, `::FFFF:${SUPERVISOR}`]) {
      assert.equal((await pedir('GET', '/api/saude', { ip })).status, 200, ip);
      assert.equal((await pedir('GET', '/api/eu', { ip, cabecalhos: doHa(DONA) })).status, 200, ip);
    }
  });
});

describe('a porta 3000 ignora os cabeçalhos do painel', () => {
  test('o cookie continua com o caminho da raiz', async () => {
    const r = await direto('POST', LOGIN, doHa({ origin: DIRETO, 'x-forwarded-proto': 'https' }), { corpo: conta() });
    assert.equal(r.status, 200);
    const cookies = r.headers.getSetCookie();
    assert.ok(cookies.length > 0);
    for (const c of cookies) {
      assert.match(c, /; Path=\/(;|$)/i);
      assert.doesNotMatch(c, /hassio_ingress|; Secure|^painel\./i);
    }
  });

  test('quem se diz do Home Assistant não entra', async () => {
    for (const ip of [novoIp(), SUPERVISOR]) assert.equal((await direto('GET', '/api/eu', doHa(DONA), { ip })).status, 401);
  });

  test('a moldura continua proibida', async () => {
    const r = await direto('GET', '/api/saude', doHa());
    assert.ok(diretivas(r).includes("frame-ancestors 'none'"));
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
  });

  test('a origem continua sendo só a do endereço configurado, até para o IP do Supervisor', async () => {
    const cookie = await cookieDireto();
    for (const ip of [novoIp(), SUPERVISOR]) {
      const r = await direto('POST', '/api/locais', doHa({ cookie, ...DONA }), { corpo: LOCAL, ip });
      assert.equal(r.status, 403);
      assert.equal(await erroDe(r), 'Origem não permitida.');
    }
    assert.equal((await direto('POST', LOGIN, doHa(), { corpo: conta() })).status, 403);
  });

  test('X-Forwarded-For trocado não escapa do limite de tentativas', async () => {
    const ip = '10.99.0.1';
    const tentar = (n: number) => direto('POST', LOGIN, { 'x-forwarded-for': `10.98.0.${n}` }, { ip, corpo: conta('dona', 'errada-errada') });
    for (let i = 0; i < 5; i++) assert.equal((await tentar(i)).status, 401);
    assert.equal((await tentar(9)).status, 429);
  });

  test('sem o modo Home Assistant, a porta 8099 não tem nada de especial', async () => {
    const r = await pedir('GET', '/api/saude', { em: semHa, ip: '192.168.0.20', cabecalhos: doHa() });
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    const gravar = await pedir('POST', LOGIN, { em: semHa, corpo: conta(), cabecalhos: doHa() });
    assert.equal(gravar.status, 403);
  });
});

test('o painel pode ser exibido só pelo próprio site', async () => {
  for (const rota of ['/api/saude', '/api/eu', '/']) {
    const r = await painel('GET', rota);
    assert.ok(diretivas(r).includes("frame-ancestors 'self'"), rota);
    assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN', rota);
  }
});

describe('origem das gravações no painel', () => {
  test('vale o mesmo nome do X-Forwarded-Host, com ou sem porta', async () => {
    for (const [origin, host] of [
      ['http://homeassistant.local:8123', 'homeassistant.local:8123'],
      ['http://homeassistant.local:8123', 'homeassistant.local'],
      ['http://HomeAssistant.local:8123', 'homeassistant.LOCAL:8123'],
      ['http://192.168.0.10:8123', '192.168.0.10:8123'],
      ['https://casa.exemplo.test', 'casa.exemplo.test'],
      ['https://casa.exemplo.test', 'casa.exemplo.test, interno.test'],
      ['http://[fd00::1]:8123', '[fd00::1]:8123'],
    ] as const) {
      const r = await painel('POST', '/api/locais', { ...DONA, origin, 'x-forwarded-host': host }, novoLocal());
      assert.equal(r.status, 201, `${origin} em ${host}`);
    }
  });

  test('nome diferente, ausente ou inválido é recusado', async () => {
    const casos: [string | undefined, string | undefined][] = [
      ['http://mal.test', 'homeassistant.local:8123'],
      ['http://homeassistant.local.mal.test', 'homeassistant.local'],
      ['http://sub.homeassistant.local', 'homeassistant.local'],
      [DIRETO, 'homeassistant.local:8123'],
      ['null', 'homeassistant.local:8123'],
      ['null', 'null'],
      ['', 'homeassistant.local'],
      [undefined, 'homeassistant.local:8123'],
      ['http://homeassistant.local:8123', undefined],
      ['http://homeassistant.local:8123', ''],
      [undefined, undefined],
    ];
    for (const [origin, host] of casos) {
      const cab = { origin, 'x-forwarded-host': host };
      const nome = `${origin} em ${host}`;
      assert.equal((await painel('POST', '/api/locais', { ...cab, ...DONA }, LOCAL)).status, 403, nome);
    }
  });

  test('gravação sem JSON é recusada', async () => {
    assert.equal((await painel('POST', '/api/locais', { ...DONA, 'content-type': 'text/plain' }, LOCAL)).status, 403);
  });
});

describe('quem está no painel', () => {
  const eu = async (extra: Cabecalhos) => (await (await painel('GET', '/api/eu', extra)).json()) as Record<string, unknown>;

  test('entra direto com a conta do Home Assistant e o perfil dela, sem cookie', async () => {
    assert.deepEqual(await eu(DONA), { nome: 'Dona', email: ADMIN, papel: 'admin', homeAssistant: true, painel: true });
    const comum = await painel('GET', '/api/eu', PESSOA);
    assert.deepEqual(comum.headers.getSetCookie(), []);
    assert.equal(((await comum.json()) as { papel: string }).papel, 'usuario');
    assert.equal((await painel('POST', '/api/locais', PESSOA, novoLocal())).status, 201);
  });

  test('sem identidade, ou com uma desconhecida, só o que é público responde', async () => {
    assert.deepEqual(await (await painel('GET', '/api/opcoes-login')).json(), { google: false, homeAssistant: true, painel: true });
    for (const cab of [{}, { 'x-remote-user-id': '' }, { 'x-remote-user-id': 'zz' }, { 'x-remote-user-name': 'dona' }, { 'x-remote-user-id': 'dona' }]) {
      for (const rota of ['/api/eu', '/api/locais', '/api/admin/acessos']) assert.equal((await painel('GET', rota, cab)).status, 401, rota);
      assert.equal((await painel('POST', '/api/locais', cab, LOCAL)).status, 401);
    }
  });

  test('a sessão da porta 3000 não troca a pessoa do painel', async () => {
    const cookie = await cookieDireto();
    assert.equal((await painel('GET', '/api/eu', { cookie })).status, 401);
    assert.equal((await eu({ cookie, ...PESSOA })).nome, 'Comum');
  });

  test('não há login nem saída no painel', async () => {
    assert.equal((await painel('POST', LOGIN, {}, conta())).status, 404);
    assert.equal((await painel('POST', '/api/auth/sign-out', DONA)).status, 404);
  });

  test('pessoa removida perde o acesso na hora, nos dois acessos', async () => {
    const cookie = await cookieDireto(COMUM);
    await gravarUsuarios(db, PESSOAS.slice(0, 1), ADMIN);
    try {
      assert.equal((await painel('GET', '/api/eu', PESSOA)).status, 401);
      assert.equal((await direto('GET', '/api/eu', { cookie })).status, 401);
      assert.equal((await direto('POST', LOGIN, {}, { corpo: conta(COMUM) })).status, 401);
    } finally {
      await gravarUsuarios(db, PESSOAS, ADMIN);
    }
  });
});

test('só o acesso direto leva ao endereço configurado; o painel nunca redireciona', async () => {
  const abrir = (porta: number, ip: string) =>
    app.request('http://homeassistant.local:8123/nao-existe', {}, { incoming: { socket: { localPort: porta, remoteAddress: ip } } });
  const fora = await abrir(3000, '192.168.0.20');
  assert.equal(fora.status, 302);
  assert.equal(fora.headers.get('location'), `${DIRETO}/`);
  const dentro = await abrir(PAINEL, SUPERVISOR);
  assert.equal(dentro.status, 404);
  assert.equal(dentro.headers.get('location'), null);
});

describe('arquivo 3D e permissão nos dois acessos', () => {
  const stl = new Uint8Array(84 + 50);
  new DataView(stl.buffer).setUint32(80, 1, true);

  for (const [nome, acesso, credencialDe] of [
    ['painel', (m: string, r: string, c: Cabecalhos, o: Opcoes) => pedir(m, r, { ...o, cabecalhos: doHa(c) }), async (login: string): Promise<Cabecalhos> => (login === COMUM ? PESSOA : DONA)],
    ['direto', direto, async (login: string): Promise<Cabecalhos> => ({ cookie: await cookieDireto(login) })],
  ] as const) {
    test(`${nome}: PUT e POST gravam o mesmo arquivo, só com login, origem e tipo certos`, async () => {
      const quem = await credencialDe(COMUM);
      const criada = await acesso('POST', '/api/pecas', quem, { corpo: { nome: `Peça ${nome}` } });
      assert.equal(criada.status, 201);
      const rota = `/api/pecas/${((await criada.json()) as { id: number }).id}/stl`;
      for (const metodo of ['PUT', 'POST']) {
        const arquivo = `${metodo.toLowerCase()}.stl`;
        const enviar = (c: Cabecalhos) => acesso(metodo, rota, { 'x-nome-arquivo': arquivo, ...c }, { bytes: stl });
        assert.equal((await enviar({})).status, 401, metodo);
        assert.equal((await enviar({ ...quem, origin: 'http://mal.test' })).status, 403, metodo);
        assert.equal((await enviar({ ...quem, 'content-type': 'application/json' })).status, 403, metodo);
        assert.equal((await enviar({ ...quem, 'x-nome-arquivo': 'virus.exe' })).status, 400, metodo);
        assert.equal((await enviar(quem)).status, 200, metodo);
        const baixado = await acesso('GET', rota, quem, {});
        assert.deepEqual(new Uint8Array(await baixado.arrayBuffer()), stl);
        assert.match(baixado.headers.get('content-disposition') ?? '', new RegExp(`${metodo.toLowerCase()}\\.stl$`));
      }
    });

    test(`${nome}: usuário comum não alcança as rotas de administrador`, async () => {
      const quem = await credencialDe(COMUM);
      for (const [metodo, rota] of [
        ['GET', 'acessos'], ['POST', 'acessos'], ['GET', 'auditoria'], ['PUT', 'configuracao'], ['GET', 'copia'], ['PUT', 'copia'],
        ['POST', 'copia/agora'], ['POST', 'impressoras'],
      ] as const) {
        assert.equal((await acesso(metodo, `/api/admin/${rota}`, quem, {})).status, 403, rota);
      }
      assert.equal((await acesso('GET', '/api/admin/acessos', await credencialDe('dona'), {})).status, 200);
    });
  }

  test('o arquivo acima de 50 MB e o JSON acima de 64 KB são recusados no painel', async () => {
    const { id } = (await (await painel('POST', '/api/pecas', DONA, { nome: 'Peça grande' })).json()) as { id: number };
    const enviar = (tamanho: number) =>
      pedir('POST', `/api/pecas/${id}/stl`, { bytes: new Uint8Array(tamanho), cabecalhos: doHa({ ...DONA, 'x-nome-arquivo': 'a.stl' }) });
    assert.equal((await enviar(50 * 1024 * 1024 + 1)).status, 413);
    assert.equal((await enviar(0)).status, 400);
    assert.equal((await painel('POST', '/api/locais', DONA, { ...LOCAL, identificacao: 'x'.repeat(70_000) })).status, 413);
  });
});
