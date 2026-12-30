import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { garantirAdmin, gerarLink } from '../servidor/acessos.ts';
import { criarApp, redeDoIp } from '../servidor/app.ts';
import { type Auth, criarAuth } from '../servidor/auth.ts';
import { abrirBanco, type Banco, transacao } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';

const ORIGEM = 'http://localhost:3000';
const ADMIN = 'admin@exemplo.test';
const SENHA = 'senha-somente-de-teste';
const env = { BETTER_AUTH_SECRET: 'x'.repeat(40), ADMIN_EMAIL: ADMIN, APP_URL: ORIGEM, CONFIAR_PROXY: '1' };

let pasta: string;
let db: Banco;
let auth: Auth;
let app: ReturnType<typeof criarApp>;
let admin = '';

interface Opcoes {
  corpo?: unknown;
  cookie?: string;
  ip?: string;
  cabecalhos?: Record<string, string>;
}

/** O limite de tentativas conta por IP. */
let ipPadrao = '10.0.0.1';
async function chamar(metodo: string, rota: string, o: Opcoes = {}) {
  const resposta = await app.request(ORIGEM + rota, {
    method: metodo,
    headers: {
      origin: ORIGEM,
      'content-type': 'application/json',
      'x-forwarded-for': o.ip ?? ipPadrao,
      cookie: o.cookie ?? '',
      ...o.cabecalhos,
    },
    body: metodo === 'GET' ? undefined : JSON.stringify(o.corpo ?? {}),
  });
  const texto = await resposta.text();
  let dados: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
  try {
    dados = JSON.parse(texto);
  } catch {
    dados = texto;
  }
  return { status: resposta.status, dados, resposta };
}

let ultimoIp = 0;
async function entrar(email: string, senha = SENHA) {
  const r = await chamar('POST', '/api/auth/sign-in/email', {
    corpo: { email, password: senha },
    ip: `10.1.0.${++ultimoIp}`,
  });
  const cookie = r.resposta.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .join('; ');
  return { ...r, cookie };
}

async function definirSenha(url: string, senha = SENHA, nome = 'Pessoa Teste') {
  return chamar('POST', '/api/acesso/definir-senha', {
    corpo: { token: url.split('/').at(-1), nome, senha },
    ip: `10.2.0.${++ultimoIp}`,
  });
}

async function criarPessoa(email: string, papel = 'usuario') {
  const { dados } = await chamar('POST', '/api/admin/acessos', { cookie: admin, corpo: { email, papel } });
  const link = await chamar('POST', `/api/admin/acessos/${dados.id}/link`, { cookie: admin });
  assert.equal((await definirSenha(link.dados.url)).status, 200);
  return { id: dados.id as number, cookie: (await entrar(email)).cookie };
}

before(async () => {
  pasta = mkdtempSync(join(tmpdir(), 'gestao3d-'));
  const cfg = lerConfig({ ...env, DB_PATH: join(pasta, 'teste.sqlite') });
  db = abrirBanco(cfg.banco);
  auth = await criarAuth(cfg, db);
  garantirAdmin(db, ADMIN);
  app = criarApp(cfg, db, auth);
  const { url } = await gerarLink(db, 'teste', cfg.appUrl, ADMIN);
  assert.equal((await definirSenha(url)).status, 200);
  const login = await entrar(ADMIN);
  assert.equal(login.status, 200, JSON.stringify(login.dados));
  admin = login.cookie;
});

after(() => {
  db.close();
  rmSync(pasta, { recursive: true, force: true });
});

describe('acesso', () => {
  test('sem login, nenhuma rota de dados responde', async () => {
    for (const rota of ['eu', 'filamentos', 'locais', 'movimentacoes', 'configuracao', 'impressoras', 'calculos', 'pecas', 'pastas', 'admin/acessos', 'admin/auditoria']) {
      assert.equal((await chamar('GET', `/api/${rota}`)).status, 401, rota);
    }
    assert.equal((await chamar('POST', '/api/locais', { corpo: {} })).status, 401);
  });

  test('só administrador vê e muda a cópia do banco', async () => {
    const { cookie } = await criarPessoa('copia@exemplo.test');
    for (const [metodo, rota] of [['GET', ''], ['PUT', ''], ['POST', '/agora']] as const) {
      assert.equal((await chamar(metodo, `/api/admin/copia${rota}`)).status, 401);
      assert.equal((await chamar(metodo, `/api/admin/copia${rota}`, { cookie })).status, 403);
    }
    assert.equal((await chamar('GET', '/api/admin/copia', { cookie: admin })).dados.config, null);
    assert.equal((await chamar('PUT', '/api/admin/copia', { cookie: admin, corpo: { destino: 'ftp' } })).status, 400);
    assert.equal((await chamar('POST', '/api/admin/copia/agora', { cookie: admin })).status, 400);
  });

  test('cadastro público e rotas não usadas da biblioteca ficam fechados', async () => {
    for (const rota of ['sign-up/email', 'update-user', 'change-password', 'delete-user', 'request-password-reset']) {
      const r = await chamar('POST', `/api/auth/${rota}`, { cookie: admin, corpo: { email: 'a@b.co', password: SENHA, name: 'A' } });
      assert.equal(r.status, 404, rota);
    }
  });

  test('gravação de outra origem ou sem JSON é recusada', async () => {
    const corpo = { tipo: 'gaveta', identificacao: 'Invasora' };
    const casos: Record<string, string>[] = [{ origin: 'https://mal.test' }, { origin: '' }, { 'content-type': 'text/plain' }];
    for (const cabecalhos of casos) {
      const r = await chamar('POST', '/api/locais', { cookie: admin, corpo, cabecalhos });
      assert.equal(r.status, 403);
    }
  });

  test('o link de senha vale uma vez e não aceita senha curta', async () => {
    const { url } = await gerarLink(db, 'teste', ORIGEM, ADMIN);
    assert.equal((await definirSenha(url, 'curta')).status, 400);
    const [a, b] = await Promise.all([definirSenha(url), definirSenha(url)]);
    assert.deepEqual([a.status, b.status].sort(), [200, 400]);
    assert.equal((await definirSenha(url)).status, 400);
    // Redefinir a senha encerra as sessões antigas.
    assert.equal((await chamar('GET', '/api/eu', { cookie: admin })).status, 401);
    admin = (await entrar(ADMIN)).cookie;
  });

  test('link vencido é recusado', async () => {
    const { url } = await gerarLink(db, 'teste', ORIGEM, ADMIN);
    db.prepare("UPDATE link_acesso SET expira_em = '2020-01-01T00:00:00.000Z'").run();
    assert.equal((await definirSenha(url)).status, 400);
  });

  test('usuário comum usa o estoque, mas não administra', async () => {
    const { cookie } = await criarPessoa('comum@exemplo.test');
    assert.equal((await chamar('GET', '/api/filamentos', { cookie })).status, 200);
    assert.equal((await chamar('GET', '/api/admin/acessos', { cookie })).status, 403);
    assert.equal((await chamar('GET', '/api/admin/auditoria', { cookie })).status, 403);
    assert.equal((await chamar('PUT', '/api/admin/configuracao', { cookie })).status, 403);
    assert.equal(
      (await chamar('POST', '/api/admin/acessos', { cookie, corpo: { email: 'x@y.co', papel: 'admin' } })).status,
      403,
    );
  });

  test('pessoa removida perde o acesso na hora e não entra de novo', async () => {
    const { id, cookie } = await criarPessoa('saiu@exemplo.test');
    assert.equal((await chamar('DELETE', `/api/admin/acessos/${id}`, { cookie: admin })).status, 200);
    assert.equal((await chamar('GET', '/api/eu', { cookie })).status, 401);
    assert.notEqual((await entrar('saiu@exemplo.test')).status, 200);
  });

  test('conta sem autorização não abre sessão', async () => {
    await criarPessoa('orfa@exemplo.test');
    db.prepare("DELETE FROM autorizado WHERE email = 'orfa@exemplo.test'").run();
    assert.notEqual((await entrar('orfa@exemplo.test')).status, 200);
  });

  test('administrador não remove a si mesmo nem o principal', async () => {
    const outro = await criarPessoa('admin2@exemplo.test', 'admin');
    const lista = (await chamar('GET', '/api/admin/acessos', { cookie: admin })).dados as { id: number; email: string }[];
    const principal = lista.find((a) => a.email === ADMIN)!.id;
    assert.equal((await chamar('DELETE', `/api/admin/acessos/${principal}`, { cookie: admin })).status, 409);
    assert.equal((await chamar('DELETE', `/api/admin/acessos/${principal}`, { cookie: outro.cookie })).status, 409);
  });

  test('outro administrador não gera link de senha do principal', async () => {
    const outro = await criarPessoa('admin3@exemplo.test', 'admin');
    const lista = (await chamar('GET', '/api/admin/acessos', { cookie: admin })).dados as { id: number; email: string }[];
    const rota = `/api/admin/acessos/${lista.find((a) => a.email === ADMIN)!.id}/link`;
    assert.equal((await chamar('POST', rota, { cookie: outro.cookie })).status, 403);
    assert.equal((await chamar('POST', rota, { cookie: admin })).status, 201);
  });

  test('limite de tentativas agrupa IPv6 pela rede /64', () => {
    assert.equal(redeDoIp('2001:db8:0:1::1'), redeDoIp('2001:0db8:0:1:ffff:2:3:4'));
    assert.notEqual(redeDoIp('2001:db8:0:1::1'), redeDoIp('2001:db8:0:2::1'));
    assert.equal(redeDoIp('::1'), '0:0:0:0');
    assert.equal(redeDoIp('::ffff:10.0.0.1'), '10.0.0.1');
    assert.equal(redeDoIp('10.0.0.1'), '10.0.0.1');
  });

  test('a sexta tentativa de senha no mesmo minuto é bloqueada', async () => {
    const tentar = (cabecalhos = {}) =>
      chamar('POST', '/api/auth/sign-in/email', { corpo: { email: ADMIN, password: 'errada-errada' }, ip: '10.9.9.9', cabecalhos });
    for (let i = 0; i < 5; i++) assert.equal((await tentar()).status, 401);
    assert.equal((await tentar()).status, 429);
    assert.equal((await tentar({ 'x-ip-cliente': '1.2.3.4' })).status, 429, 'IP forjado no cabeçalho interno');
    assert.equal((await tentar({ 'x-forwarded-for': '1.2.3.4, 10.9.9.9' })).status, 429, 'IP forjado antes do proxy');
  });

  test('tentativas de adivinhar o link de senha são limitadas', async () => {
    const tentar = () =>
      chamar('POST', '/api/acesso/definir-senha', { corpo: { token: 'x'.repeat(43), nome: 'Teste', senha: SENHA }, ip: '10.8.8.8' });
    for (let i = 0; i < 10; i++) assert.equal((await tentar()).status, 400);
    assert.equal((await tentar()).status, 429);
  });

  test('sair encerra a sessão no servidor', async () => {
    const { cookie } = await entrar(ADMIN);
    assert.equal((await chamar('POST', '/api/auth/sign-out', { cookie })).status, 200);
    assert.equal((await chamar('GET', '/api/eu', { cookie })).status, 401);
  });

  test('cookie de sessão é HttpOnly e SameSite', async () => {
    const { resposta } = await entrar(ADMIN);
    const cookie = resposta.headers.getSetCookie().find((c) => c.includes('session_token'))!;
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Lax/i);
  });

  test('cabeçalhos de segurança e respostas sem cache', async () => {
    const { resposta } = await chamar('GET', '/api/opcoes-login');
    assert.match(resposta.headers.get('content-security-policy')!, /frame-ancestors 'none'/);
    assert.equal(resposta.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(resposta.headers.get('cache-control'), 'no-store');
  });
});

describe('Google', () => {
  test('só cria conta para e-mail autorizado', async () => {
    const ctx = await auth.$context;
    const criar = (email: string, emailVerified = true) =>
      ctx.internalAdapter
        .createOAuthUser({ email, name: 'G', emailVerified }, { providerId: 'google', accountId: email })
        .then((r) => r?.user ?? null)
        .catch(() => null);
    assert.equal(await criar('estranho@exemplo.test'), null);
    assert.equal(db.prepare("SELECT 1 FROM user WHERE email = 'estranho@exemplo.test'").get(), undefined);
    await chamar('POST', '/api/admin/acessos', { cookie: admin, corpo: { email: 'google@exemplo.test', papel: 'usuario' } });
    assert.equal(await criar('google@exemplo.test', false), null, 'e-mail não verificado pelo Google');
    const usuario = await criar('google@exemplo.test');
    assert.ok(usuario);
    assert.ok(await ctx.internalAdapter.createSession(usuario.id));
    db.prepare('UPDATE user SET emailVerified = 0 WHERE id = ?').run(usuario.id);
    assert.equal(await ctx.internalAdapter.createSession(usuario.id).catch(() => null), null);
  });

  test('com credencial, envia ao Google e recusa retorno para outro site', async () => {
    const cfg = lerConfig({ ...env, DB_PATH: join(pasta, 'teste.sqlite'), GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'segredo' });
    const original = app;
    app = criarApp(cfg, db, await criarAuth(cfg, db));
    try {
      const r = await chamar('POST', '/api/auth/sign-in/social', { corpo: { provider: 'google', callbackURL: '/' }, ip: '10.3.0.1' });
      assert.equal(r.status, 200);
      const url = new URL(r.dados.url);
      assert.equal(url.hostname, 'accounts.google.com');
      assert.equal(url.searchParams.get('redirect_uri'), `${ORIGEM}/api/auth/callback/google`);
      assert.ok(url.searchParams.get('state'));
      const mal = await chamar('POST', '/api/auth/sign-in/social', {
        corpo: { provider: 'google', callbackURL: 'https://mal.test' },
        ip: '10.3.0.2',
      });
      assert.equal(mal.status, 403);
    } finally {
      app = original;
    }
  });
});

describe('estoque', () => {
  let teste = 0;
  beforeEach(() => void (ipPadrao = `10.3.0.${++teste}`));
  const post = (rota: string, corpo: unknown = {}) => chamar('POST', rota, { cookie: admin, corpo });
  const filamento = async (id: number) =>
    (await chamar('GET', '/api/filamentos', { cookie: admin })).dados.find((f: { id: number }) => f.id === id);
  let n = 0;
  const novoLocal = async () =>
    (await post('/api/locais', { tipo: 'gaveta', identificacao: `Gaveta ${++n}`, linhas: 2, colunas: 3 })).dados.id as number;
  const dados = { material: 'PLA', cor: 'Preto', loja: 'Loja A', precoCentavos: 10000, dataCompra: '2026-11-05', quantidadeG: 1000, embalagem: '' };
  const novo = async (localId: number) => {
    const r = await post('/api/filamentos', { ...dados, localId });
    assert.equal(r.status, 201, JSON.stringify(r.dados));
    return r.dados.id as number;
  };

  test('cadastro guarda preço, data, quantidade, loja e local e registra a compra', async () => {
    const localId = await novoLocal();
    const f = await filamento(await novo(localId));
    assert.equal(f.precoCentavos, 10000);
    assert.equal(f.dataCompra, '2026-11-05');
    assert.equal(f.loja, 'Loja A');
    assert.equal(f.saldoG, 1000);
    assert.equal(f.localId, localId);
    const h = await chamar('GET', `/api/movimentacoes?filamentoId=${f.id}`, { cookie: admin });
    assert.equal(h.dados.itens[0].tipo, 'compra');
  });

  test('guarda o tom da cor e recusa tom inválido', async () => {
    const localId = await novoLocal();
    const r = await post('/api/filamentos', { ...dados, corHex: '#1A1A1A', localId });
    assert.equal((await filamento(r.dados.id)).corHex, '#1a1a1a');
    assert.equal((await filamento(await novo(localId))).corHex, '');
    const editar = (corHex: string) =>
      chamar('PUT', `/api/filamentos/${r.dados.id}`, { cookie: admin, corpo: { ...dados, corHex } });
    assert.equal((await editar('red;background:url(x)')).status, 400);
    assert.equal((await editar('#ff7a00')).status, 200);
    assert.equal((await filamento(r.dados.id)).corHex, '#ff7a00');
  });

  test('dual color guarda a segunda cor e volta a uma cor só', async () => {
    const localId = await novoLocal();
    const { id } = (await post('/api/filamentos', { ...dados, cor2: ' Azul ', cor2Hex: '#1565D8', localId })).dados;
    const cores = async () => {
      const f = await filamento(id);
      return [f.cor, f.cor2, f.cor2Hex, f.marca, f.loja, f.quantidadeG];
    };
    const resto = ['', dados.loja, dados.quantidadeG];
    assert.deepEqual(await cores(), [dados.cor, 'Azul', '#1565d8', ...resto]);
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${id}`, { cookie: admin })).dados.itens[0];
    assert.equal(h.cor2, 'Azul');
    const editar = (mudanca: object) =>
      chamar('PUT', `/api/filamentos/${id}`, { cookie: admin, corpo: { ...dados, ...mudanca } });
    assert.equal((await editar({ cor2: 'Azul', cor2Hex: 'url(x)' })).status, 400);
    assert.equal((await editar({ cor2: '', cor2Hex: '#1565d8' })).status, 200);
    assert.deepEqual(await cores(), [dados.cor, '', '', ...resto]);
  });

  test('embalagem é escolhida, e "novo na caixa" sai quando o rolo é usado', async () => {
    const localId = await novoLocal();
    const criar = async (embalagem: string) => (await post('/api/filamentos', { ...dados, embalagem, localId })).dados.id as number;
    const ler = async (id: number) => (await filamento(id)).embalagem;
    const editar = (id: number, corpo: object) =>
      chamar('PUT', `/api/filamentos/${id}`, { cookie: admin, corpo: { ...dados, ...corpo } });
    const consumir = async (filamentoId: number) => {
      const r = await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 100 });
      assert.equal(r.status, 201, JSON.stringify(r.dados));
      return r.dados.id as number;
    };

    const saco = await criar('saco');
    await consumir(saco);
    assert.equal(await ler(saco), 'saco');

    const caixa = await criar('caixa');
    for (const ruim of ['outra', true, undefined]) assert.equal((await editar(caixa, { embalagem: ruim })).status, 400);
    await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId: caixa, destinoId: await novoLocal() });
    assert.equal(await ler(caixa), 'caixa');
    assert.equal((await editar(caixa, { embalagem: 'caixa', quantidadeG: 900 })).status, 200);
    assert.equal(await ler(caixa), 'caixa');
    await consumir(caixa);
    assert.equal(await ler(caixa), '');
    assert.equal((await editar(caixa, { embalagem: 'caixa', quantidadeG: 900, cor: 'Verde' })).status, 409);
    assert.deepEqual([await ler(caixa), (await filamento(caixa)).cor], ['', 'Preto']);
    assert.equal((await editar(caixa, { embalagem: 'saco', quantidadeG: 900 })).status, 200);
    assert.equal(await ler(caixa), 'saco');
  });

  test('peça é cadastrada por qualquer autorizado e o histórico guarda o nome', async () => {
    const { cookie } = await criarPessoa('peca@exemplo.test');
    const criar = (corpo: object) => chamar('POST', '/api/pecas', { cookie, corpo });
    const { status, dados: peca } = await criar({ nome: ' Suporte ', pesoG: 80 });
    assert.equal(status, 201);
    assert.equal((await criar({ nome: 'suporte' })).status, 409);
    for (const ruim of [{ nome: ' ' }, { nome: 'B', pesoG: 0 }, { nome: 'B', pesoG: 1.5 }]) {
      assert.equal((await criar(ruim)).status, 400, JSON.stringify(ruim));
    }
    assert.equal((await criar({ nome: 'Vaso' })).status, 201);
    const lista = async () => (await chamar('GET', '/api/pecas', { cookie })).dados.map((p: { nome: string; pesoG: number }) => [p.nome, p.pesoG]);
    assert.deepEqual(await lista(), [['Suporte', 80], ['Vaso', null]]);

    const filamentoId = await novo(await novoLocal());
    await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 80, detalhe: 'Suporte' });
    const rota = `/api/pecas/${peca.id}`;
    assert.equal((await chamar('PUT', rota, { cookie, corpo: { nome: 'Vaso' } })).status, 409);
    assert.equal((await chamar('PUT', rota, { cookie, corpo: { nome: 'Suporte novo', pesoG: 90 } })).status, 200);
    assert.deepEqual(await lista(), [['Suporte novo', 90], ['Vaso', null]]);
    assert.equal((await chamar('DELETE', rota, { cookie })).status, 200);
    assert.equal((await chamar('DELETE', rota, { cookie })).status, 404);
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${filamentoId}`, { cookie })).dados.itens[0];
    assert.deepEqual([h.tipo, h.detalhe], ['consumo', 'Suporte']);
  });

  test('pastas do Acervo: criar, mover, renomear e excluir sem perder peças', async () => {
    const { cookie } = await criarPessoa('pastas@exemplo.test');
    const pedir = (metodo: string, rota: string, corpo?: object, quem = cookie) => chamar(metodo, rota, { cookie: quem, corpo });
    const nova = async (nome: string) => (await pedir('POST', '/api/pastas', { nome })).dados.id as number;
    assert.equal((await pedir('POST', '/api/pastas', { nome: 'X' }, '')).status, 401);
    for (const nome of ['  ', 'a'.repeat(61)]) assert.equal((await pedir('POST', '/api/pastas', { nome })).status, 400);
    const casa = await nova(' Casa ');
    const aneis = await nova('Anéis');
    assert.equal((await pedir('POST', '/api/pastas', { nome: 'casa' })).status, 409);

    const criar = (corpo: object) => pedir('POST', '/api/pecas', corpo);
    assert.equal((await criar({ nome: 'Perdida', pastaId: 99999 })).status, 404);
    const vaso = (await criar({ nome: 'Vaso da pasta', pastaId: casa })).dados.id;
    const onde = async () => (await pedir('GET', '/api/pecas')).dados.find((p: { id: number }) => p.id === vaso)?.pastaId;
    const totais = async () => (await pedir('GET', '/api/pastas')).dados.pastas.map((p: { nome: string; total: number }) => [p.nome, p.total]);
    assert.deepEqual(await totais(), [['Anéis', 0], ['Casa', 1]]);

    // Editar sem informar a pasta, como faz a tela antiga, não tira a peça dela.
    await pedir('PUT', `/api/pecas/${vaso}`, { nome: 'Vaso da pasta', pesoG: 10 });
    assert.equal(await onde(), casa);
    const mover = (pastaId: unknown) => pedir('PUT', `/api/pecas/${vaso}/pasta`, { pastaId });
    assert.equal((await mover(99999)).status, 404);
    assert.equal((await mover('casa')).status, 400);
    assert.equal((await mover(aneis)).status, 200);
    assert.equal(await onde(), aneis);

    assert.equal((await pedir('PUT', `/api/pastas/${aneis}`, { nome: 'CASA' })).status, 409);
    assert.equal((await pedir('PUT', `/api/pastas/${aneis}`, { nome: 'ANÉIS' })).status, 200);
    const antes = (await pedir('GET', '/api/pastas')).dados.semPasta;
    assert.equal((await pedir('DELETE', `/api/pastas/${aneis}`)).status, 200);
    assert.equal((await pedir('DELETE', `/api/pastas/${aneis}`)).status, 404);
    assert.equal(await onde(), null);
    assert.equal((await pedir('GET', '/api/pastas')).dados.semPasta, antes + 1);
  });

  test('STL da peça é validado, guardado, baixado e removido', async () => {
    const { cookie } = await criarPessoa('stl@exemplo.test');
    const { id } = (await chamar('POST', '/api/pecas', { cookie, corpo: { nome: 'Com STL' } })).dados;
    const rota = `/api/pecas/${id}/stl`;
    const binario = Buffer.alloc(84 + 50 * 2, 7);
    binario.writeUInt32LE(2, 80);
    const enviar = (corpo: Buffer, cabecalhos: Record<string, string> = {}, caminho = rota) =>
      app.request(ORIGEM + caminho, {
        method: 'PUT',
        headers: {
          origin: ORIGEM,
          'content-type': 'application/octet-stream',
          'x-nome-arquivo': encodeURIComponent('../pasta/Peça "1".STL'),
          'content-length': String(corpo.length),
          cookie,
          ...cabecalhos,
        },
        body: new Uint8Array(corpo),
      });
    assert.equal((await enviar(binario, { cookie: '' })).status, 401);
    assert.equal((await enviar(binario, { origin: 'https://outro.site' })).status, 403);
    assert.equal((await enviar(binario, { 'content-type': 'text/plain' })).status, 403);
    assert.equal((await enviar(binario, { 'x-nome-arquivo': '%E0%A4%A' })).status, 400);
    assert.equal((await enviar(binario, {}, '/api/pecas/99999/stl')).status, 404);
    assert.equal((await enviar(Buffer.from('<script>alert(1)</script>'))).status, 400);
    assert.equal((await enviar(binario.subarray(0, 150))).status, 400);
    assert.equal((await enviar(binario, { 'content-length': String(50 * 1024 * 1024 + 1) })).status, 413);
    assert.equal((await chamar('GET', rota, { cookie })).status, 404);

    assert.equal((await enviar(binario)).status, 200);
    const baixar = () => app.request(ORIGEM + rota, { headers: { cookie } });
    const baixado = await baixar();
    assert.deepEqual(Buffer.from(await baixado.arrayBuffer()), binario);
    assert.equal(baixado.headers.get('content-type'), 'application/octet-stream');
    assert.equal(baixado.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(baixado.headers.get('content-disposition'), "attachment; filename*=UTF-8''Pe%C3%A7a%201.stl");
    assert.equal((await app.request(ORIGEM + rota)).status, 401);

    const texto = Buffer.from('solid x\nfacet normal 0 0 1\nendfacet\nendsolid x\n');
    assert.equal((await enviar(texto)).status, 200);
    const p = (await chamar('GET', '/api/pecas', { cookie })).dados.find((x: { id: number }) => x.id === id);
    assert.deepEqual([p.stlArquivo, p.stlBytes], ['Peça 1.stl', texto.length]);
    assert.equal((await chamar('DELETE', rota, { cookie })).status, 200);
    assert.equal((await chamar('DELETE', rota, { cookie })).status, 404);

    // Outros formatos 3D entram; o que não é 3D, não.
    const comNome = (nome: string, corpo: Buffer) => enviar(corpo, { 'x-nome-arquivo': encodeURIComponent(nome) });
    assert.equal((await comNome('pagina.html', Buffer.from('<script>'))).status, 400);
    assert.equal((await comNome('sem extensao', binario)).status, 400);
    assert.equal((await comNome('vazio.step', Buffer.alloc(0))).status, 400);
    assert.equal((await comNome('falso.3mf', Buffer.from('nada'))).status, 400);
    assert.equal((await comNome('vaso.3mf', Buffer.from('PK\x03\x04 3D/3dmodel.model'))).status, 200);
    assert.equal((await comNome('C:\\pasta\\Peça final.STEP', Buffer.from('ISO-10303-21;'))).status, 200);
    const passo = await baixar();
    assert.equal(passo.headers.get('content-disposition'), "attachment; filename*=UTF-8''Pe%C3%A7a%20final.step");
    assert.equal(await passo.text(), 'ISO-10303-21;');

    // Miniatura: só PNG pequeno, do arquivo atual, e some quando o STL é trocado.
    await enviar(binario);
    const png = (largura: number) => {
      const b = Buffer.alloc(40);
      b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      b.writeUInt32BE(largura, 16);
      b.writeUInt32BE(210, 20);
      return b;
    };
    const imagem = `/api/pecas/${id}/miniatura`;
    const guardar = (b: Buffer, stlBytes = binario.length, quem = cookie) =>
      chamar('PUT', imagem, { cookie: quem, corpo: { png: b.toString('base64'), stlBytes } });
    const versao = async () =>
      (await chamar('GET', '/api/pecas', { cookie })).dados.find((x: { id: number }) => x.id === id).miniatura as string | null;
    assert.equal((await guardar(png(280), binario.length, '')).status, 401);
    assert.equal((await guardar(Buffer.from('<svg onload="alert(1)"></svg>'))).status, 400);
    assert.equal((await guardar(png(5000))).status, 400);
    assert.equal((await guardar(png(280), 1)).status, 409);
    assert.equal((await chamar('GET', imagem, { cookie })).status, 404);
    assert.equal((await guardar(png(280))).status, 200);
    const primeira = await versao();
    const vista = await app.request(ORIGEM + imagem, { headers: { cookie } });
    assert.deepEqual(Buffer.from(await vista.arrayBuffer()), png(280));
    assert.deepEqual([vista.headers.get('content-type'), vista.headers.get('cache-control')], ['image/png', 'private, max-age=86400']);
    assert.equal((await app.request(ORIGEM + imagem)).status, 401);
    await guardar(png(280));
    assert.ok(primeira && (await versao()) !== primeira);
    await enviar(binario);
    assert.equal(await versao(), null);
    assert.equal((await chamar('DELETE', `/api/pecas/${id}`, { cookie })).status, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM peca_stl').get()!.n, 0);
  });

  test('tipo do filamento é guardado, editado e aparece no histórico', async () => {
    const localId = await novoLocal();
    const { id } = (await post('/api/filamentos', { ...dados, variacao: ' Silk ', localId })).dados;
    assert.equal((await filamento(id)).variacao, 'Silk');
    const editar = (variacao: string) =>
      chamar('PUT', `/api/filamentos/${id}`, { cookie: admin, corpo: { ...dados, variacao } });
    assert.equal((await editar('x'.repeat(81))).status, 400);
    assert.equal((await editar('Fosco')).status, 200);
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${id}`, { cookie: admin })).dados.itens[0];
    assert.deepEqual([h.tipo, h.variacao], ['compra', 'Fosco']);
  });

  test('recusa dados inválidos', async () => {
    const localId = await novoLocal();
    const ruins = [
      { quantidadeG: 0 }, { quantidadeG: 1.5 }, { precoCentavos: -1 }, { dataCompra: '2026-02-30' },
      { dataCompra: '2999-01-01' }, { material: ' ' }, { loja: '' }, { localId: 99999 }, { localId: undefined },
    ];
    for (const ruim of ruins) {
      const r = await post('/api/filamentos', { ...dados, localId, ...ruim });
      assert.ok([400, 404].includes(r.status), JSON.stringify(ruim));
    }
  });

  test('consumo reduz o saldo e nunca o deixa negativo', async () => {
    const filamentoId = await novo(await novoLocal());
    const consumo = await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 250 });
    assert.deepEqual([consumo.status, consumo.dados.saldoG], [201, 750]);
    assert.equal((await filamento(filamentoId)).saldoG, 750);
    const r = await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 751 });
    assert.equal(r.status, 409);
    assert.match(r.dados.erro, /750 g/);
  });

  test('consumos simultâneos não passam do saldo', async () => {
    const filamentoId = await novo(await novoLocal());
    const r = await Promise.all(
      Array.from({ length: 5 }, () => post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 300 })),
    );
    assert.equal(r.filter((x) => x.status === 201).length, 3);
    assert.equal((await filamento(filamentoId)).saldoG, 100);
  });

  test('estorno devolve o saldo e só acontece uma vez', async () => {
    const filamentoId = await novo(await novoLocal());
    const { id } = (await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 100 })).dados;
    const estorno = await post(`/api/movimentacoes/${id}/estorno`);
    assert.equal(estorno.status, 201);
    assert.equal((await filamento(filamentoId)).saldoG, 1000);
    assert.equal((await post(`/api/movimentacoes/${id}/estorno`)).status, 409);
    assert.equal((await post(`/api/movimentacoes/${estorno.dados.id}/estorno`)).status, 409);
  });

  test('histórico filtra por tipo e período e soma o consumo sem os estornados', async () => {
    const filamentoId = await novo(await novoLocal());
    const consumir = async (gramas: number) => (await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas })).dados.id;
    await consumir(100);
    await post(`/api/movimentacoes/${await consumir(40)}/estorno`);
    await consumir(25);
    const listar = (filtro: string) => chamar('GET', `/api/movimentacoes?filamentoId=${filamentoId}&${filtro}`, { cookie: admin });
    const tipos = (r: Awaited<ReturnType<typeof listar>>) => r.dados.itens.map((m: { tipo: string }) => m.tipo);
    const tudo = await listar('');
    assert.deepEqual([tipos(tudo).length, tudo.dados.consumoG], [5, 125]);
    const compras = await listar('tipo=compra');
    assert.deepEqual([tipos(compras), compras.dados.consumoG], [['compra'], 125]);
    const hora = (ms: number) => new Date(Date.now() + ms).toISOString();
    const dentro = await listar(`de=${hora(-60_000)}&ate=${hora(60_000)}`);
    assert.deepEqual([tipos(dentro).length, dentro.dados.consumoG], [5, 125]);
    for (const fora of [`de=${hora(60_000)}`, `ate=${hora(-60_000)}`]) {
      const r = await listar(fora);
      assert.deepEqual([tipos(r), r.dados.consumoG], [[], 0]);
    }
    for (const ruim of ['tipo=outro', 'de=ontem', 'ate=2026-12-01', "de=' OR 1=1"]) assert.equal((await listar(ruim)).status, 400, ruim);
  });

  test('transferência muda o local e o estorno devolve', async () => {
    const [a, b] = [await novoLocal(), await novoLocal()];
    const filamentoId = await novo(a);
    const t = await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: b });
    assert.equal(t.status, 201);
    assert.equal((await filamento(filamentoId)).localId, b);
    assert.equal((await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: b })).status, 400);
    assert.equal((await post(`/api/movimentacoes/${t.dados.id}/estorno`)).status, 201);
    assert.equal((await filamento(filamentoId)).localId, a);
  });

  test('posição em texto continua valendo no local antigo, sem linhas e colunas', async () => {
    const [a, b] = [await novoLocal(), await novoLocal()];
    db.prepare('UPDATE local SET linhas = 0, colunas = 0 WHERE id IN (?, ?)').run(a, b);
    const { id } = (await post('/api/filamentos', { ...dados, localId: a, posicao: ' Lado esquerdo ' })).dados;
    const mover = (destinoId: number, posicao?: string) =>
      post('/api/movimentacoes', { tipo: 'transferencia', filamentoId: id, destinoId, posicao });
    const situacao = async () => {
      const f = await filamento(id);
      return [f.localId, f.posicao];
    };
    assert.deepEqual(await situacao(), [a, 'Lado esquerdo']);
    assert.equal((await mover(a, 'Lado esquerdo')).status, 400);
    assert.equal((await mover(a, 'x'.repeat(81))).status, 400);
    const t = await mover(a, 'Fundo');
    assert.deepEqual(await situacao(), [a, 'Fundo']);
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${id}`, { cookie: admin })).dados.itens[0];
    assert.deepEqual([h.origemPosicao, h.destinoPosicao], ['Lado esquerdo', 'Fundo']);
    const t2 = await mover(b);
    assert.deepEqual(await situacao(), [b, '']);
    assert.equal((await post(`/api/movimentacoes/${t.dados.id}/estorno`)).status, 409);
    assert.equal((await post(`/api/movimentacoes/${t2.dados.id}/estorno`)).status, 201);
    assert.deepEqual(await situacao(), [a, 'Fundo']);
    assert.equal((await post(`/api/movimentacoes/${t.dados.id}/estorno`)).status, 201);
    assert.deepEqual(await situacao(), [a, 'Lado esquerdo']);
  });

  test('local exige linhas e colunas, e só diminui sem rolo no espaço retirado', async () => {
    const corpo = { tipo: 'gaveta', identificacao: 'Com grade' };
    for (const ruim of [{}, { linhas: 2 }, { linhas: 0, colunas: 2 }, { linhas: 2, colunas: 21 }, { linhas: 1.5, colunas: 2 }]) {
      assert.equal((await post('/api/locais', { ...corpo, ...ruim })).status, 400, JSON.stringify(ruim));
    }
    const { id } = (await post('/api/locais', { ...corpo, linhas: 2, colunas: 3 })).dados;
    assert.equal((await post('/api/filamentos', { ...dados, localId: id, posicao: 'linha 2, coluna 3' })).status, 201);
    const editar = (linhas: number, colunas: number) =>
      chamar('PUT', `/api/locais/${id}`, { cookie: admin, corpo: { ...corpo, linhas, colunas } });
    assert.equal((await editar(1, 3)).status, 409);
    assert.equal((await editar(2, 2)).status, 409);
    assert.equal((await editar(3, 3)).status, 200);
    const l = (await chamar('GET', '/api/locais', { cookie: admin })).dados.find((x: { id: number }) => x.id === id);
    assert.deepEqual([l.linhas, l.colunas], [3, 3]);
  });

  test('cada espaço aceita um rolo, e o esgotado libera o dele', async () => {
    const localId = await novoLocal();
    const criar = (posicao: string) => post('/api/filamentos', { ...dados, localId, posicao });
    const mover = (filamentoId: number, posicao: string, destinoId = localId) =>
      post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId, posicao });
    const estornar = (id: number) => post(`/api/movimentacoes/${id}/estorno`);
    const onde = async (id: number) => (await filamento(id)).posicao;
    const [v1, v2] = ['linha 1, coluna 1', 'linha 1, coluna 2'];

    const a = (await criar(v1)).dados.id as number;
    assert.equal((await criar(v1)).status, 409);
    assert.equal((await criar('linha 3, coluna 1')).status, 409);
    assert.equal((await criar('linha 0, coluna 1')).status, 409);
    assert.equal((await criar('Fundo')).status, 400);
    const b = (await criar('')).dados.id as number;
    assert.equal((await mover(b, v1)).status, 409);
    assert.equal(await onde(b), '');

    const ida = (await mover(a, v2)).dados.id as number;
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${a}`, { cookie: admin })).dados.itens[0];
    assert.deepEqual([h.origemPosicao, h.destinoPosicao], [v1, v2]);
    assert.equal((await mover(b, v1)).status, 201);
    assert.equal((await estornar(ida)).status, 409);
    assert.equal(await onde(a), v2);
    assert.equal((await mover(b, 'linha 2, coluna 1')).status, 201);
    assert.equal((await estornar(ida)).status, 201);
    assert.equal(await onde(a), v1);

    const consumo = async () => (await post('/api/movimentacoes', { tipo: 'consumo', filamentoId: a, gramas: 1000 })).dados.id as number;
    await estornar(await consumo());
    assert.equal(await onde(a), v1);
    const gasto = await consumo();
    assert.equal((await mover(a, v2)).status, 409);
    assert.equal((await mover(b, v1)).status, 201);
    assert.equal((await estornar(gasto)).status, 201);
    assert.deepEqual([await onde(a), (await filamento(a)).saldoG, await onde(b)], ['', 1000, v1]);
  });

  test('ajuste define o saldo contado e exige motivo', async () => {
    const filamentoId = await novo(await novoLocal());
    assert.equal((await post('/api/movimentacoes', { tipo: 'ajuste', filamentoId, saldoG: 900 })).status, 400);
    assert.equal((await post('/api/movimentacoes', { tipo: 'ajuste', filamentoId, saldoG: 900, detalhe: 'Pesei o rolo' })).status, 201);
    assert.equal((await filamento(filamentoId)).saldoG, 900);
  });

  test('corrigir a quantidade comprada ajusta o saldo e respeita o que já foi usado', async () => {
    const filamentoId = await novo(await novoLocal());
    await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 600 });
    const editar = (quantidadeG: number) =>
      chamar('PUT', `/api/filamentos/${filamentoId}`, { cookie: admin, corpo: { ...dados, quantidadeG } });
    assert.equal((await editar(750)).status, 200);
    assert.equal((await filamento(filamentoId)).saldoG, 150);
    assert.equal((await editar(500)).status, 409);
    assert.equal((await filamento(filamentoId)).quantidadeG, 750);
  });

  test('estorno da compra zera o rolo, mesmo após correção', async () => {
    const filamentoId = await novo(await novoLocal());
    await chamar('PUT', `/api/filamentos/${filamentoId}`, { cookie: admin, corpo: { ...dados, quantidadeG: 750 } });
    const h = await chamar('GET', `/api/movimentacoes?filamentoId=${filamentoId}`, { cookie: admin });
    const compra = h.dados.itens.find((m: { tipo: string }) => m.tipo === 'compra').id;
    assert.equal((await post(`/api/movimentacoes/${compra}/estorno`)).status, 201);
    assert.equal((await filamento(filamentoId)).saldoG, 0);
  });

  test('local ocupado não pode ser excluído; vazio pode, e o nome volta a ficar livre', async () => {
    const [a, b] = [await novoLocal(), await novoLocal()];
    const filamentoId = await novo(a);
    const excluir = () => chamar('DELETE', `/api/locais/${a}`, { cookie: admin });
    assert.equal((await excluir()).status, 409);
    await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: b });
    assert.equal((await excluir()).status, 200);
    assert.equal((await post('/api/locais', { tipo: 'gaveta', identificacao: `gaveta ${n - 1}`, linhas: 1, colunas: 1 })).status, 201);
    assert.equal((await post('/api/locais', { tipo: 'gaveta', identificacao: `GAVETA ${n}`, linhas: 1, colunas: 1 })).status, 409);
  });

  test('armário nasce com prateleiras e gavetas, e só diminui retirando as vazias', async () => {
    const parte = (quantidade: unknown, linhas: unknown = 1, colunas: unknown = 4) => ({ quantidade, linhas, colunas });
    const corpo = { tipo: 'armario', identificacao: 'Armário P', prateleiras: parte(3), gavetas: parte(2, 2, 2) };
    for (const ruim of [
      { prateleiras: undefined },
      { prateleiras: parte(21) },
      { prateleiras: parte(-1) },
      { prateleiras: parte(1.5) },
      { gavetas: parte(1, 0) },
      { prateleiras: parte(0), gavetas: parte(0) },
    ]) {
      assert.equal((await post('/api/locais', { ...corpo, ...ruim })).status, 400, JSON.stringify(ruim));
    }
    const { id } = (await post('/api/locais', corpo)).dados;
    const partes = async () =>
      (await chamar('GET', '/api/locais', { cookie: admin })).dados.filter((l: { armarioId: number }) => l.armarioId === id);
    const editar = (mudanca: object) => chamar('PUT', `/api/locais/${id}`, { cookie: admin, corpo: { ...corpo, ...mudanca } });
    const inicio = await partes();
    assert.deepEqual(
      inicio.map((l: { caminho: string; linhas: number; colunas: number }) => [l.caminho, l.linhas, l.colunas]),
      [
        ['Armário P, Prateleira 1', 1, 4],
        ['Armário P, Prateleira 2', 1, 4],
        ['Armário P, Prateleira 3', 1, 4],
        ['Armário P, Gaveta 1', 2, 2],
        ['Armário P, Gaveta 2', 2, 2],
      ],
    );
    // O rolo vai para a divisão, nunca para o armário.
    assert.equal((await post('/api/filamentos', { ...dados, localId: id })).status, 409);
    const filamentoId = await novo(inicio[2].id);
    assert.equal((await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: id })).status, 409);
    assert.deepEqual([(await filamento(filamentoId)).localNome, (await filamento(filamentoId)).armarioId], ['Armário P, Prateleira 3', id]);

    // Prateleira 3 ocupada: nada muda, nem a gaveta pedida na mesma edição.
    assert.equal((await editar({ prateleiras: parte(2), gavetas: parte(4) })).status, 409);
    assert.deepEqual(await partes(), inicio);
    const t = await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: inicio[0].id, posicao: 'linha 1, coluna 2' });
    assert.equal(t.status, 201);
    assert.equal((await editar({ prateleiras: parte(2), gavetas: parte(3, 1, 1) })).status, 200);
    assert.deepEqual(
      (await partes()).map((l: { identificacao: string; colunas: number }) => [l.identificacao, l.colunas]),
      [['Prateleira 1', 4], ['Prateleira 2', 4], ['Gaveta 1', 2], ['Gaveta 2', 2], ['Gaveta 3', 1]],
    );
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${filamentoId}`, { cookie: admin })).dados.itens[0];
    assert.deepEqual([h.origem, h.destino], ['Armário P, Prateleira 3', 'Armário P, Prateleira 1']);

    // Tela que ainda mostrava 3 prateleiras não desfaz o que outra pessoa mudou.
    assert.equal((await editar({ prateleiras: { ...parte(3), antes: 3 }, gavetas: parte(3) })).status, 409);
    assert.equal((await editar({ prateleiras: { ...parte(2), antes: 2 }, gavetas: { ...parte(3), antes: 3 } })).status, 200);

    // Outro armário pode repetir os nomes de dentro; o mesmo armário, não.
    assert.equal((await post('/api/locais', { ...corpo, identificacao: 'Armário Q' })).status, 201);
    const repetida = { tipo: 'gaveta', identificacao: 'gaveta 1', linhas: 1, colunas: 1, armarioId: id };
    assert.equal((await post('/api/locais', repetida)).status, 409);

    // Excluir o armário leva as divisões, só quando tudo está vazio.
    const excluir = () => chamar('DELETE', `/api/locais/${id}`, { cookie: admin });
    assert.equal((await excluir()).status, 409);
    await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId: await novoLocal() });
    assert.equal((await excluir()).status, 200);
    assert.deepEqual(await partes(), []);
  });

  test('armário e gaveta antigos ganham a nova estrutura sem mover os rolos', async () => {
    const antigo = Number(
      db.prepare("INSERT INTO local (tipo, identificacao, linhas, colunas) VALUES ('armario', 'Armário antigo', 2, 2)").run().lastInsertRowid,
    );
    const noArmario = (await post('/api/filamentos', { ...dados, localId: antigo, posicao: 'linha 2, coluna 1' })).dados.id;
    const gaveta = await novoLocal();
    const naGaveta = (await post('/api/filamentos', { ...dados, localId: gaveta, posicao: 'linha 1, coluna 3' })).dados.id;
    const lugar = async (id: number) => {
      const f = await filamento(id);
      return [f.localId, f.localNome, f.posicao];
    };
    const vazio = { quantidade: 0, linhas: 1, colunas: 1 };
    const semMesmo = { tipo: 'gaveta', identificacao: 'Armário antigo', linhas: 2, colunas: 2, armarioId: antigo };
    assert.equal((await chamar('PUT', `/api/locais/${antigo}`, { cookie: admin, corpo: semMesmo })).status, 400);
    const armario = { tipo: 'armario', identificacao: 'Armário antigo', prateleiras: { quantidade: 2, linhas: 1, colunas: 3 }, gavetas: vazio };
    assert.equal((await chamar('PUT', `/api/locais/${antigo}`, { cookie: admin, corpo: armario })).status, 200);
    assert.deepEqual(await lugar(noArmario), [antigo, 'Armário antigo', 'linha 2, coluna 1']);

    // A gaveta solta entra no armário com o rolo e a posição.
    const g = { tipo: 'gaveta', identificacao: 'Gaveta azul', linhas: 2, colunas: 3 };
    const editar = (id: number, corpo: object) => chamar('PUT', `/api/locais/${id}`, { cookie: admin, corpo });
    assert.equal((await editar(gaveta, { ...g, armarioId: antigo })).status, 200);
    assert.deepEqual(await lugar(naGaveta), [gaveta, 'Armário antigo, Gaveta azul', 'linha 1, coluna 3']);
    // Tela antiga não envia o armário: a gaveta continua nele.
    assert.equal((await editar(gaveta, g)).status, 200);
    assert.equal((await filamento(naGaveta)).armarioId, antigo);

    // Mover do armário para a prateleira pode ser desfeito.
    const prateleira = (await chamar('GET', '/api/locais', { cookie: admin })).dados.find((l: { armarioId: number }) => l.armarioId === antigo).id;
    const t = await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId: noArmario, destinoId: prateleira, posicao: 'linha 1, coluna 1' });
    assert.equal(t.status, 201);
    assert.equal((await post(`/api/movimentacoes/${t.dados.id}/estorno`)).status, 201);
    assert.deepEqual(await lugar(noArmario), [antigo, 'Armário antigo', 'linha 2, coluna 1']);

    // Combinações sem sentido são recusadas.
    assert.equal((await editar(gaveta, { ...armario, identificacao: 'Dentro' })).status, 409);
    assert.equal((await editar(antigo, { ...g, identificacao: 'Virou gaveta' })).status, 409);
    assert.equal((await post('/api/locais', { ...g, identificacao: 'Na gaveta', armarioId: gaveta })).status, 400);
    assert.equal((await post('/api/locais', { ...g, identificacao: 'Sem armário', armarioId: 999999 })).status, 404);
    // E a gaveta pode voltar a ficar solta.
    assert.equal((await editar(gaveta, { ...g, armarioId: null })).status, 200);
    assert.deepEqual(await lugar(naGaveta), [gaveta, 'Gaveta azul', 'linha 1, coluna 3']);
  });

  test('local não ganha grade com dois rolos na mesma posição', async () => {
    const localId = await novoLocal();
    db.prepare('UPDATE local SET linhas = 0, colunas = 0 WHERE id = ?').run(localId);
    const criar = () => post('/api/filamentos', { ...dados, localId, posicao: 'linha 1, coluna 1' });
    assert.equal((await criar()).status, 201);
    const { id } = (await criar()).dados;
    const editar = () =>
      chamar('PUT', `/api/locais/${localId}`, { cookie: admin, corpo: { tipo: 'gaveta', identificacao: 'Repetida', linhas: 1, colunas: 2 } });
    assert.equal((await editar()).status, 409);
    await post('/api/movimentacoes', { tipo: 'transferencia', filamentoId: id, destinoId: localId, posicao: 'linha 1, coluna 2' });
    assert.equal((await editar()).status, 200);
  });

  test('saldo não volta para um local excluído', async () => {
    const a = await novoLocal();
    const filamentoId = await novo(a);
    const { id } = (await post('/api/movimentacoes', { tipo: 'consumo', filamentoId, gramas: 1000 })).dados;
    assert.equal((await chamar('DELETE', `/api/locais/${a}`, { cookie: admin })).status, 200);
    assert.equal((await post(`/api/movimentacoes/${id}/estorno`)).status, 409);
  });

  test('histórico e auditoria não podem ser alterados nem no banco', () => {
    assert.throws(() => db.exec('UPDATE movimentacao SET delta_g = 1'), /não pode ser editado/);
    assert.throws(() => db.exec('DELETE FROM movimentacao'), /não pode ser apagado/);
    assert.throws(() => db.exec('DELETE FROM auditoria'), /não pode ser apagada/);
  });

  test('texto com SQL é guardado como texto', async () => {
    const cor = "'); DROP TABLE filamento; --";
    const r = await post('/api/filamentos', { ...dados, cor, localId: await novoLocal() });
    assert.equal((await filamento(r.dados.id)).cor, cor);
  });

  test('configuração é validada e salva', async () => {
    const atual = (await chamar('GET', '/api/configuracao', { cookie: admin })).dados;
    const salvar = (c: unknown) => chamar('PUT', '/api/admin/configuracao', { cookie: admin, corpo: c });
    assert.equal((await salvar({ ...atual, estoqueMinimoG: -1 })).status, 400);
    assert.equal((await salvar({ ...atual, estoqueMinimoG: 500 })).status, 200);
    assert.equal((await chamar('GET', '/api/configuracao', { cookie: admin })).dados.estoqueMinimoG, 500);
  });

  const valores = { potenciaW: 100, tarifaKwh: 1, desgasteHora: 2, maoDeObra: 5, perdasPct: 10, lucroPct: 50 };
  const impressoras = async () => (await chamar('GET', '/api/impressoras', { cookie: admin })).dados;

  test('cada impressora tem os próprios valores e só administrador altera', async () => {
    assert.equal((await impressoras())[0].nome, 'Impressora 1');
    const nova = { nome: ' Sala ', modelo: 'Modelo X', valores };
    const { cookie } = await criarPessoa('impressora@exemplo.test');
    assert.equal((await chamar('GET', '/api/impressoras', { cookie })).status, 200);
    assert.equal((await chamar('POST', '/api/admin/impressoras', { cookie, corpo: nova })).status, 403);
    const { status, dados: criada } = await post('/api/admin/impressoras', nova);
    assert.equal(status, 201);
    assert.equal((await chamar('PUT', `/api/admin/impressoras/${criada.id}`, { cookie, corpo: nova })).status, 403);
    assert.equal((await chamar('DELETE', `/api/admin/impressoras/${criada.id}`, { cookie })).status, 403);
    assert.equal((await post('/api/admin/impressoras', { ...nova, nome: 'sala' })).status, 409);
    assert.equal((await post('/api/admin/impressoras', { ...nova, nome: ' ' })).status, 400);
    assert.equal((await post('/api/admin/impressoras', { nome: 'B', valores: { ...valores, perdasPct: 101 } })).status, 400);
    const editada = { nome: 'Sala', valores: { ...valores, potenciaW: 250 } };
    const editar = (id: number) => chamar('PUT', `/api/admin/impressoras/${id}`, { cookie: admin, corpo: editada });
    assert.equal((await editar(criada.id)).status, 200);
    assert.equal((await editar(99999)).status, 404);
    const lista = await impressoras();
    assert.equal(lista.find((i: { id: number }) => i.id === criada.id).valores.potenciaW, 250);
    assert.notEqual(lista.find((i: { nome: string }) => i.nome === 'Impressora 1').valores.potenciaW, 250);
  });

  test('impressora com AMS recebe vários rolos e pergunta o consumo ao tirar', async () => {
    const nova = { nome: 'Com AMS', valores };
    for (const ams of [-1, 1.5, 17, '4']) {
      assert.equal((await post('/api/admin/impressoras', { ...nova, ams })).status, 400, String(ams));
    }
    const { id } = (await post('/api/admin/impressoras', { ...nova, ams: 3 })).dados;
    const ler = async () => (await impressoras()).find((i: { id: number }) => i.id === id);
    const editar = (mudanca: object) => chamar('PUT', `/api/admin/impressoras/${id}`, { cookie: admin, corpo: { ...nova, ...mudanca } });
    const espacos = async () => (await ler()).rolos.map((r: { filamentoId: number; espaco: number }) => [r.espaco, r.filamentoId]);
    const local = await novoLocal();
    const [a, b, c] = [await novo(local), await novo(local), await novo(local)];
    const saldos = async () => [(await filamento(a)).saldoG, (await filamento(b)).saldoG, (await filamento(c)).saldoG];
    const { cookie } = await criarPessoa('ams@exemplo.test');
    const montar = (corpo: object, impressora = id) => chamar('POST', `/api/impressoras/${impressora}/rolos`, { cookie, corpo });
    const tirar = (corpo: object) => chamar('POST', `/api/impressoras/${id}/retirada`, { cookie, corpo });
    const consumir = (corpo: object) => chamar('POST', `/api/impressoras/${id}/consumo`, { cookie, corpo });

    // Só entra em espaço que existe e está livre. Na impressora, o rolo sai do local.
    assert.equal((await chamar('POST', `/api/impressoras/${id}/rolos`, { corpo: { filamentoId: a, espaco: 1 } })).status, 401);
    assert.equal((await montar({ filamentoId: a, espaco: 4 })).status, 409);
    assert.equal((await montar({ filamentoId: a, espaco: 0 })).status, 400);
    assert.equal((await montar({ filamentoId: 999999, espaco: 1 })).status, 404);
    assert.equal((await montar({ filamentoId: a, espaco: 1 }, 999999)).status, 404);
    assert.equal((await montar({ filamentoId: a, espaco: 1 })).status, 201);
    assert.equal((await montar({ filamentoId: b, espaco: 1 })).status, 409);
    assert.equal((await montar({ filamentoId: b, espaco: 3 })).status, 201);
    const naImpressora = await filamento(a);
    assert.deepEqual([naImpressora.localId, naImpressora.localNome, naImpressora.posicao], [null, 'Com AMS', 'espaço 1']);
    const sala = (await post('/api/admin/impressoras', { nome: 'Sem AMS', valores })).dados.id;
    assert.equal((await montar({ filamentoId: a, espaco: 1 }, sala)).status, 409);
    assert.equal((await montar({ filamentoId: c, espaco: 2 }, sala)).status, 409);
    // Na mesma impressora, os rolos trocam de espaço.
    assert.equal((await montar({ filamentoId: a, espaco: 3 })).status, 201);
    assert.deepEqual(await espacos(), [[1, b], [3, a]]);

    // Tela antiga não envia o AMS, e ele continua. Diminuir exige espaços vazios.
    assert.equal((await editar({})).status, 200);
    assert.equal((await ler()).ams, 3);
    assert.equal((await editar({ ams: 2 })).status, 409);
    assert.equal((await editar({ ams: 0 })).status, 409);
    assert.equal((await chamar('DELETE', `/api/admin/impressoras/${id}`, { cookie: admin })).status, 409);

    // Consumo em vários rolos: todos ou nenhum.
    const dois = (x: number, y: number) => ({ detalhe: 'Vaso', rolos: [{ filamentoId: a, gramas: x }, { filamentoId: b, gramas: y }] });
    assert.equal((await consumir(dois(100, 1001))).status, 409);
    assert.equal((await consumir(dois(100, 0))).status, 400);
    assert.equal((await consumir({ rolos: [] })).status, 400);
    assert.equal((await consumir({ rolos: [{ filamentoId: a, gramas: 1 }, { filamentoId: a, gramas: 1 }] })).status, 400);
    assert.equal((await consumir({ rolos: [{ filamentoId: c, gramas: 1 }] })).status, 409);
    assert.deepEqual(await saldos(), [1000, 1000, 1000]);
    const { status, dados: feito } = await consumir(dois(100, 35));
    assert.equal(status, 201);
    assert.equal(feito.ids.length, 2);
    assert.deepEqual(await saldos(), [900, 965, 1000]);
    const registrado = async () => (await ler()).rolos.map((r: { registradoG: number }) => r.registradoG);
    assert.deepEqual(await registrado(), [35, 100]);
    await post(`/api/movimentacoes/${feito.ids[1]}/estorno`);
    assert.deepEqual(await registrado(), [0, 100]);

    // Trocar desconta do rolo que sai. Se algo falha, nada muda.
    for (const gramas of [-1, 1.5, undefined]) assert.equal((await tirar({ filamentoId: a, gramas })).status, 400);
    assert.equal((await tirar({ filamentoId: a, gramas: 901 })).status, 409);
    assert.equal((await montar({ filamentoId: c, espaco: 1, sai: { filamentoId: a, gramas: 20 } })).status, 409);
    assert.deepEqual([await saldos(), await espacos()], [[900, 1000, 1000], [[1, b], [3, a]]]);
    const troca = await montar({ filamentoId: c, espaco: 3, sai: { filamentoId: a, gramas: 20 } });
    assert.equal(troca.status, 201);
    assert.deepEqual([await saldos(), await espacos()], [[880, 1000, 1000], [[1, b], [3, c]]]);
    const h = (await chamar('GET', `/api/movimentacoes?filamentoId=${a}`, { cookie })).dados.itens[0];
    assert.deepEqual([h.tipo, h.deltaG, h.detalhe], ['consumo', -20, 'Ao tirar de Com AMS']);

    // Tela desatualizada não desconta duas vezes, nem ao repetir o envio.
    assert.equal((await tirar({ filamentoId: b, gramas: 5, registradoG: 7 })).status, 409);
    assert.equal((await consumir({ rolos: [{ filamentoId: b, gramas: 5, registradoG: 7 }] })).status, 409);
    const repetido = { rolos: [{ filamentoId: b, gramas: 5, registradoG: 0 }, { filamentoId: c, gramas: 5, registradoG: 0 }] };
    const primeiro = await consumir(repetido);
    assert.deepEqual([primeiro.status, (await consumir(repetido)).status], [201, 409]);
    assert.deepEqual(await saldos(), [880, 995, 995]);
    // Desfazer vários: todos ou nenhum.
    const { ids } = primeiro.dados;
    assert.equal((await post('/api/movimentacoes/estornos', { ids: [ids[0], 999999] })).status, 404);
    assert.deepEqual(await saldos(), [880, 995, 995]);
    assert.equal((await post('/api/movimentacoes/estornos', { ids })).status, 201);
    assert.deepEqual(await saldos(), [880, 1000, 1000]);

    // Desfazer a troca devolve os gramas e a conta do que já foi registrado.
    const { ids: [movimentacao], desde } = troca.dados.saida;
    const volta = { filamentoId: a, espaco: 3, desde, estornar: [movimentacao] };
    assert.equal((await montar(volta)).status, 409);
    assert.equal((await montar({ ...volta, filamentoId: c, espaco: 2 })).status, 404);
    assert.deepEqual(await saldos(), [880, 1000, 1000]);
    assert.equal((await montar({ ...volta, sai: { filamentoId: c, gramas: 0 } })).status, 201);
    assert.deepEqual([await saldos(), await espacos(), await registrado()], [[900, 1000, 1000], [[1, b], [3, a]], [0, 100]]);

    // Com 0 g o rolo sai sem registro. Rolo esgotado sai, mas não entra.
    assert.equal((await montar({ filamentoId: b, espaco: 1, sai: { filamentoId: b, gramas: 1000 } })).status, 400);
    const sair = await tirar({ filamentoId: b, gramas: 0 });
    assert.deepEqual([sair.status, sair.dados.ids.length, sair.dados.saldoG], [201, 0, 1000]);
    assert.equal((await tirar({ filamentoId: b, gramas: 0 })).status, 409);
    assert.equal((await tirar({ filamentoId: a, gramas: 900 })).status, 201);
    assert.equal((await montar({ filamentoId: a, espaco: 1 })).status, 409);
    assert.equal((await editar({ ams: 0 })).status, 200);
    assert.equal((await chamar('DELETE', `/api/admin/impressoras/${id}`, { cookie: admin })).status, 200);
  });

  test('rolo na impressora libera o lugar dele e volta ao sair', async () => {
    const { id } = (await post('/api/admin/impressoras', { nome: 'Libera lugar', valores })).dados;
    const local = await novoLocal();
    const outroLocal = await novoLocal();
    const [v1, v2] = ['linha 1, coluna 1', 'linha 1, coluna 2'];
    const criar = async (posicao: string) => (await post('/api/filamentos', { ...dados, localId: local, posicao })).dados.id as number;
    const mover = (filamentoId: number, destinoId: number, posicao: string) =>
      post('/api/movimentacoes', { tipo: 'transferencia', filamentoId, destinoId, posicao });
    const montar = (corpo: object) => post(`/api/impressoras/${id}/rolos`, { espaco: 1, ...corpo });
    const tirar = (corpo: object) => post(`/api/impressoras/${id}/retirada`, { gramas: 0, ...corpo });
    const lugar = async (f: number) => {
      const { localId, posicao } = await filamento(f);
      return [localId, posicao];
    };
    const a = await criar(v1);

    // Volta ao mesmo espaço quando ele continua livre.
    assert.equal((await montar({ filamentoId: a })).status, 201);
    assert.deepEqual(await lugar(a), [null, '']);
    assert.match((await tirar({ filamentoId: a })).dados.lugar, /linha 1, coluna 1$/);
    assert.deepEqual(await lugar(a), [local, v1]);

    // Outro rolo pode ocupar o espaço. Na troca, quem sai fica com o lugar de quem entra se era o dele.
    const movida = await mover(a, local, v2);
    await montar({ filamentoId: a });
    const b = await criar(v2);
    assert.equal((await mover(a, outroLocal, v1)).status, 409);
    assert.equal((await post(`/api/movimentacoes/${movida.dados.id}/estorno`)).status, 409);
    assert.equal((await montar({ filamentoId: b, sai: { filamentoId: a, gramas: 0 } })).status, 201);
    assert.deepEqual([await lugar(a), await lugar(b)], [[local, v2], [null, '']]);
    // Espaço ocupado: sai sem posição.
    assert.equal((await tirar({ filamentoId: b })).status, 201);
    assert.deepEqual(await lugar(b), [local, '']);

    // Com destino escolhido, a mudança entra no histórico. Destino ocupado não grava nada.
    await montar({ filamentoId: b });
    assert.equal((await tirar({ filamentoId: b, gramas: 10, destino: { localId: local, posicao: v2 } })).status, 409);
    assert.deepEqual([await lugar(b), (await filamento(b)).saldoG], [[null, ''], 1000]);
    assert.equal((await tirar({ filamentoId: b, gramas: 10, destino: { localId: outroLocal, posicao: v1 } })).status, 201);
    assert.deepEqual([await lugar(b), (await filamento(b)).saldoG], [[outroLocal, v1], 990]);
    const { itens } = (await chamar('GET', `/api/movimentacoes?filamentoId=${b}`, { cookie: admin })).dados;
    assert.deepEqual([itens[0].tipo, itens[0].destinoPosicao, itens[1].tipo], ['transferencia', v1, 'consumo']);

    // O local vazio pode ser excluído com o rolo na impressora, e desfazer o consumo continua possível.
    await montar({ filamentoId: b });
    assert.equal((await chamar('DELETE', `/api/locais/${outroLocal}`, { cookie: admin })).status, 200);
    const fim = (await tirar({ filamentoId: b, gramas: 990 })).dados;
    assert.equal((await montar({ filamentoId: b, estornar: fim.ids, desde: fim.desde })).status, 201);
    assert.equal((await filamento(b)).saldoG, 990);
    assert.match((await tirar({ filamentoId: b })).dados.lugar, /que foi excluído$/);
    assert.equal((await mover(b, local, v1)).status, 201);
  });

  test('cálculo com vários filamentos guarda cada um e o antigo continua abrindo', async () => {
    const localId = await novoLocal();
    const [a, b] = [await novo(localId), await novo(localId)];
    const { cookie } = await criarPessoa('varios@exemplo.test');
    const { id: impressoraId } = (await post('/api/admin/impressoras', { nome: 'Multicor', valores })).dados;
    const itens = [
      { filamentoId: a, gramas: 80, precoKg: 100 },
      { filamentoId: b, gramas: 20.5, precoKg: 200 },
    ];
    const salvar = (filamentos: unknown) =>
      chamar('POST', '/api/calculos', { cookie, corpo: { nome: 'Duas cores', impressoraId, filamentos, valores: { ...valores, horas: 4 } } });
    assert.equal((await salvar([])).dados.erro, 'Escolha pelo menos um filamento.');
    assert.equal((await salvar([itens[0], itens[0]])).status, 400);
    assert.equal((await salvar([itens[0], { ...itens[1], filamentoId: 99999 }])).status, 404);
    const { status, dados: salvo } = await salvar(itens);
    assert.equal(status, 201);
    const ler = async () => (await chamar('GET', '/api/calculos', { cookie })).dados.find((c: { id: number }) => c.id === salvo.id);
    const c = await ler();
    // Material 8 + 4,10 e o resto igual ao cálculo de um filamento: (12,10 + 8,40) × 1,1 + 5.
    assert.deepEqual([c.custoCentavos, c.valores.pesoG, c.filamento], [2755, 100.5, 'PLA Preto + PLA Preto']);
    assert.deepEqual(c.filamentos, itens.map((i) => ({ ...i, nome: 'PLA Preto' })));
    db.prepare("UPDATE calculo SET filamentos = '' WHERE id = ?").run(salvo.id);
    assert.deepEqual((await ler()).filamentos.map((f: { filamentoId: number; gramas: number }) => [f.filamentoId, f.gramas]), [[a, 100.5]]);
  });

  test('consumo de vários rolos grava todos ou nenhum', async () => {
    const localId = await novoLocal();
    const [a, b] = [await novo(localId), await novo(localId)];
    const { cookie } = await criarPessoa('consumos@exemplo.test');
    const consumir = (rolos: unknown, quem = cookie) =>
      chamar('POST', '/api/movimentacoes/consumos', { cookie: quem, corpo: { detalhe: 'Vaso', rolos } });
    const saldos = async () => [(await filamento(a)).saldoG, (await filamento(b)).saldoG];
    assert.equal((await consumir([{ filamentoId: a, gramas: 10 }], '')).status, 401);
    assert.equal((await consumir([])).status, 400);
    assert.equal((await consumir([{ filamentoId: a, gramas: 0 }])).status, 400);
    assert.equal((await consumir([{ filamentoId: a, gramas: 1 }, { filamentoId: a, gramas: 1 }])).status, 400);
    assert.ok((await consumir([{ filamentoId: a, gramas: 10 }, { filamentoId: b, gramas: 1001 }])).status >= 400);
    assert.deepEqual(await saldos(), [1000, 1000]);
    const { status, dados: r } = await consumir([{ filamentoId: a, gramas: 80 }, { filamentoId: b, gramas: 25 }]);
    assert.equal(status, 201);
    assert.deepEqual(await saldos(), [920, 975]);
    assert.equal((await chamar('POST', '/api/movimentacoes/estornos', { cookie, corpo: { ids: r.ids } })).status, 201);
    assert.deepEqual(await saldos(), [1000, 1000]);
  });

  test('cálculo salvo não muda depois e só é excluído por quem salvou ou administrador', async () => {
    const localId = await novoLocal();
    const filamentoId = await novo(localId);
    const { id: impressoraId } = (await post('/api/admin/impressoras', { nome: 'Provisória', valores })).dados;
    const corpo = { nome: ' Suporte ', impressoraId, filamentoId, valores: { ...valores, precoKg: 100, pesoG: 80, horas: 4 } };
    const dono = (await criarPessoa('dono@exemplo.test')).cookie;
    const outro = (await criarPessoa('outro@exemplo.test')).cookie;
    const salvar = (mudanca: object = {}) => chamar('POST', '/api/calculos', { cookie: dono, corpo: { ...corpo, ...mudanca } });
    assert.equal((await salvar({ nome: ' ' })).status, 400);
    assert.equal((await salvar({ impressoraId: 99999 })).status, 404);
    assert.equal((await salvar({ filamentoId: 99999 })).status, 404);
    assert.equal((await salvar({ valores: { ...corpo.valores, pesoG: -1 } })).status, 400);
    const extremo = { ...corpo.valores, precoKg: 1e9, pesoG: 1e6, lucroPct: 10_000, perdasPct: 100 };
    assert.equal((await salvar({ valores: extremo })).status, 400);
    const { status, dados: salvo } = await salvar({ custoCentavos: 1, vendaCentavos: 1 });
    assert.equal(status, 201);

    // Material 8 + energia 0,40 + desgaste 8 = 16,40; perdas 1,64; mão de obra 5.
    const ler = async (cookie: string) =>
      (await chamar('GET', '/api/calculos', { cookie })).dados.find((c: { id: number }) => c.id === salvo.id);
    const c = await ler(outro);
    assert.deepEqual([c.nome, c.custoCentavos, c.vendaCentavos], ['Suporte', 2304, 3456]);
    assert.deepEqual([c.podeExcluir, 'email' in c], [false, false]);
    assert.deepEqual([(await ler(dono)).podeExcluir, (await ler(admin)).podeExcluir], [true, true]);
    assert.equal((await filamento(filamentoId)).saldoG, 1000);

    await chamar('PUT', `/api/filamentos/${filamentoId}`, { cookie: admin, corpo: { ...dados, cor: 'Verde', precoCentavos: 1 } });
    assert.equal((await chamar('DELETE', `/api/admin/impressoras/${impressoraId}`, { cookie: admin })).status, 200);
    const depois = await ler(dono);
    assert.deepEqual(
      [depois.impressoraId, depois.impressora, depois.filamento, depois.vendaCentavos],
      [null, 'Provisória', 'PLA Preto', 3456],
    );

    const excluir = (cookie: string) => chamar('DELETE', `/api/calculos/${salvo.id}`, { cookie });
    assert.equal((await excluir(outro)).status, 403);
    assert.equal((await excluir(dono)).status, 200);
    assert.equal((await excluir(admin)).status, 404);
  });
});

test('banco da versão anterior recebe a coluna nova sem perder dados', () => {
  const caminho = join(pasta, 'antigo.sqlite');
  let antigo = abrirBanco(caminho);
  antigo.exec(`ALTER TABLE filamento DROP COLUMN cor_hex;
    ALTER TABLE filamento DROP COLUMN posicao;
    ALTER TABLE filamento DROP COLUMN variacao;
    ALTER TABLE filamento DROP COLUMN cor2;
    ALTER TABLE filamento DROP COLUMN cor2_hex;
    ALTER TABLE filamento DROP COLUMN embalagem;
    ALTER TABLE movimentacao DROP COLUMN origem_posicao;
    ALTER TABLE movimentacao DROP COLUMN destino_posicao;
    DROP TABLE rolo_impressora;
    ALTER TABLE impressora DROP COLUMN ams;
    INSERT INTO local (id, tipo, identificacao) VALUES (1, 'gaveta', 'G1');
    INSERT INTO filamento (material, cor, loja, preco_centavos, data_compra, quantidade_g, local_id, criado_em)
    VALUES ('PLA', 'Preto', 'Loja', 1, '2026-01-01', 1000, 1, 'x')`);
  antigo.close();
  antigo = abrirBanco(caminho);
  assert.deepEqual(
    { ...antigo.prepare('SELECT cor, cor_hex, posicao, variacao, cor2, cor2_hex, embalagem FROM filamento').get() },
    { cor: 'Preto', cor_hex: '', posicao: '', variacao: '', cor2: '', cor2_hex: '', embalagem: '' },
  );
  antigo.prepare('SELECT origem_posicao, destino_posicao FROM movimentacao').all();
  assert.deepEqual({ ...antigo.prepare('SELECT nome, ams FROM impressora').get() }, { nome: 'Impressora 1', ams: 0 });
  assert.equal(antigo.prepare('SELECT COUNT(*) AS n FROM rolo_impressora').get()!.n, 0);
  antigo.close();
});

test('banco sem armários recebe a estrutura e mantém locais e rolos', () => {
  const caminho = join(pasta, 'sem-armario.sqlite');
  let b = abrirBanco(caminho);
  b.exec(`DROP INDEX local_unico_no_armario;
    ALTER TABLE local DROP COLUMN armario_id;
    CREATE UNIQUE INDEX local_unico ON local (identificacao COLLATE NOCASE) WHERE ativo = 1;
    INSERT INTO local (id, tipo, identificacao, linhas, colunas) VALUES (1, 'armario', 'A1', 2, 3);
    INSERT INTO filamento (material, cor, loja, preco_centavos, data_compra, quantidade_g, local_id, posicao, criado_em)
    VALUES ('PLA', 'Preto', 'Loja', 1, '2026-01-01', 1000, 1, 'linha 1, coluna 1', 'x')`);
  b.close();
  for (let vez = 0; vez < 2; vez++) {
    b = abrirBanco(caminho);
    assert.deepEqual({ ...b.prepare('SELECT linhas, colunas, armario_id FROM local').get() }, { linhas: 2, colunas: 3, armario_id: null });
    assert.deepEqual({ ...b.prepare('SELECT local_id, posicao FROM filamento').get() }, { local_id: 1, posicao: 'linha 1, coluna 1' });
    b.close();
  }
});

test('marcação antiga de sílica vira a embalagem "saco", uma vez só', () => {
  const caminho = join(pasta, 'silica.sqlite');
  const embalagens = (b: Banco) => b.prepare('SELECT embalagem FROM filamento ORDER BY id').all().map((f) => f.embalagem);
  let antigo = abrirBanco(caminho);
  antigo.exec(`ALTER TABLE filamento DROP COLUMN embalagem;
    ALTER TABLE filamento ADD COLUMN silica INTEGER NOT NULL DEFAULT 0 CHECK (silica IN (0, 1));
    INSERT INTO local (id, tipo, identificacao) VALUES (1, 'gaveta', 'G1');
    INSERT INTO filamento (material, cor, loja, preco_centavos, data_compra, quantidade_g, local_id, criado_em, silica)
    VALUES ('PLA', 'Preto', 'Loja', 1, '2026-01-01', 1000, 1, 'x', 1), ('PLA', 'Azul', 'Loja', 1, '2026-01-01', 1000, 1, 'x', 0)`);
  antigo.close();
  antigo = abrirBanco(caminho);
  assert.deepEqual(embalagens(antigo), ['saco', '']);
  antigo.exec("UPDATE filamento SET embalagem = 'caixa' WHERE id = 1");
  antigo.close();
  antigo = abrirBanco(caminho);
  assert.deepEqual(embalagens(antigo), ['caixa', '']);
  antigo.close();
});

test('valores padrão antigos passam para a primeira impressora, uma vez só', () => {
  const caminho = join(pasta, 'sem-impressoras.sqlite');
  const nomes = (b: Banco) => b.prepare('SELECT nome, valores FROM impressora').all();
  let antigo = abrirBanco(caminho);
  antigo.exec(`DROP TABLE calculo; DROP TABLE rolo_impressora; DROP TABLE impressora;
    INSERT INTO configuracao (id, dados) VALUES (1, '{"estoqueMinimoG":200,"potenciaW":333,"tarifaKwh":1.5,"desgasteHora":2,"maoDeObra":0,"perdasPct":7,"lucroPct":80}')`);
  antigo.close();
  antigo = abrirBanco(caminho);
  const [primeira] = nomes(antigo);
  assert.equal(primeira?.nome, 'Impressora 1');
  assert.deepEqual(JSON.parse(primeira?.valores as string), {
    potenciaW: 333, tarifaKwh: 1.5, desgasteHora: 2, maoDeObra: 0, perdasPct: 7, lucroPct: 80,
  });
  // Quem exclui a impressora não a recebe de volta ao reiniciar.
  antigo.exec('DELETE FROM impressora');
  antigo.close();
  antigo = abrirBanco(caminho);
  assert.equal(nomes(antigo).length, 0);
  antigo.close();
});

test('transação desfaz tudo quando falha', async () => {
  const contar = () => db.prepare('SELECT COUNT(*) AS n FROM auditoria').get()!.n;
  const antes = contar();
  await assert.rejects(
    transacao(db, () => {
      db.prepare("INSERT INTO auditoria (usuario_email, acao, criado_em) VALUES ('a', 'b', 'c')").run();
      throw new Error('falha proposital');
    }),
  );
  assert.equal(contar(), antes);
});

test('configuração insegura impede o servidor de iniciar', () => {
  assert.throws(() => lerConfig({ ...env, BETTER_AUTH_SECRET: 'curto' }), /32 caracteres/);
  assert.throws(() => lerConfig({ ...env, APP_URL: 'http://meusite.com' }), /https/);
  assert.throws(() => lerConfig({ ...env, GOOGLE_CLIENT_ID: 'so-um' }), /juntos/);
  assert.throws(() => lerConfig({ ...env, APP_URL: 'https://meusite.com', CONFIAR_PROXY: '0' }), /CONFIAR_PROXY/);
  assert.ok(lerConfig({ ...env, APP_URL: 'https://meusite.com' }).https);
});

test('http só vale neste computador e em IP de rede interna', () => {
  const google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'segredo' };
  const ler = (host: string) => lerConfig({ ...env, ...google, APP_URL: `http://${host}:3000` });
  for (const ip of ['192.168.11.246', '10.0.0.5', '172.16.0.1', '172.31.255.1']) {
    const cfg = ler(ip);
    assert.equal(cfg.host, ip);
    assert.equal(cfg.google, null);
  }
  assert.equal(ler('localhost').host, '127.0.0.1');
  assert.ok(ler('localhost').google);
  for (const fora of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '192.169.0.1', '192.168.0.1.site.com', '10.site.com', '0.0.0.0']) {
    assert.throws(() => ler(fora), /https/);
  }
});
