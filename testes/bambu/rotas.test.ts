import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { abrirBanco } from '../../servidor/banco.ts';
import { ADMIN, AMS, type Ambiente, CONEXAO, criarAmbiente, estado, IP_PROPRIO, PESSOA, semReservados, PRAZO } from './ambiente.ts';
import { ACESSO, EMAIL } from './nuvem.ts';
import { ate, CODIGO, fatiado, IP, OUTRA_SERIE, placa, SERIE } from './simulador.ts';

const LOCAL = { modo: 'local', ip: IP, serie: SERIE, codigo: CODIGO };
const DE_TODOS = [
  ['GET', '/api/impressoras/1/ao-vivo'], ['GET', '/api/impressoes/pendentes'],
  ['POST', '/api/impressoes/1/consumo'], ['POST', '/api/impressoes/1/descarte'],
] as const;
const DO_ADMIN = [
  ['GET', ''], ['PUT', ''], ['DELETE', '/codigo'], ['POST', '/teste'], ['POST', '/certificado'], ['POST', '/nuvem/codigo'],
  ['POST', '/nuvem/login'], ['GET', '/nuvem/impressoras'], ['DELETE', '/nuvem'],
] as const;

describe('permissões', () => {
  test('sem login ou com a pessoa removida, nada responde; só administrador mexe na conexão', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    const antes = JSON.stringify(a.db.prepare('SELECT * FROM conexao_impressora').all());
    for (const quem of [null, 'removida@exemplo.test']) {
      for (const [metodo, rota] of DE_TODOS) assert.equal((await a.chamar(quem, metodo, rota)).status, 401, rota);
      for (const [metodo, rota] of DO_ADMIN) assert.equal((await a.chamar(quem, metodo, CONEXAO + rota)).status, 401, rota);
    }
    // Corpos válidos, para a recusa não vir da validação.
    const corpos: Record<string, object> = { '': LOCAL, '/nuvem/codigo': { email: EMAIL }, '/nuvem/login': { email: EMAIL, codigo: '123456' } };
    for (const [metodo, rota] of DO_ADMIN) assert.equal((await a.chamar(PESSOA, metodo, CONEXAO + rota, corpos[rota])).status, 403, rota);
    assert.equal((await a.chamar(PESSOA, 'DELETE', '/api/admin/impressoras/1?confirmar=pendencia')).status, 403);
    assert.equal(JSON.stringify(a.db.prepare('SELECT * FROM conexao_impressora').all()), antes);
    assert.deepEqual([a.sim.pedidos.length, a.nuvem.pedidos.length], [0, 0]);

    assert.equal((await a.chamar(PESSOA, 'GET', DE_TODOS[0][1])).status, 200);
    assert.equal((await a.chamar(PESSOA, 'GET', DE_TODOS[1][1])).status, 200);
    a.db.prepare('DELETE FROM autorizado WHERE email = ?').run(PESSOA);
    assert.equal((await a.chamar(PESSOA, 'GET', DE_TODOS[0][1])).status, 401);
  });

  test('impressora que não existe: 404 em todas as rotas', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    assert.equal((await a.chamar(PESSOA, 'GET', '/api/impressoras/9/ao-vivo')).status, 404);
    for (const [metodo, rota] of DO_ADMIN) {
      assert.equal((await a.chamar(ADMIN, metodo, CONEXAO.replace('/1/', '/9/') + rota, rota === '' ? LOCAL : {})).status, 404, `${metodo} ${rota}`);
    }
    assert.equal((await a.chamar(PESSOA, 'GET', '/api/impressoras/abc/ao-vivo')).status, 400);
  });
});

test('nada reservado aparece em resposta, auditoria, log ou, sem cifra, no banco', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  a.rolo(1000, 1);
  a.sim.arquivos.itens.set('/Peça.3mf', fatiado(placa(1, 60, [{ id: 1, gramas: 85.4 }])));
  a.sim.mqtt.estado = estado('RUNNING', 'Peça', 1, { ams: AMS });
  assert.equal((await a.admin('PUT', '', { ...LOCAL, serie: SERIE.toLowerCase() })).status, 200);
  await ate(() => a.vivo().estado, 'leitura');
  await a.confirmar();
  assert.equal((await a.admin('POST', '/nuvem/codigo', { email: EMAIL })).status, 200);
  assert.equal((await a.admin('POST', '/nuvem/login', { email: EMAIL, codigo: '123456' })).status, 201);
  assert.equal((await a.admin('POST', '/teste')).dados.peso.ok, true);
  await a.sincronizar();

  // `chamar` confere cada resposta: a de quem não é administrador e, para o que é segredo, também a dele.
  const vivo = (await a.chamar(PESSOA, 'GET', '/api/impressoras/1/ao-vivo')).dados;
  assert.deepEqual(Object.keys(vivo).sort(), ['aviso', 'conexao', 'estado', 'impressao', 'lidoEm', 'nuvemVence', 'via']);
  assert.deepEqual(Object.keys(vivo.estado).sort(), ['ams', 'camada', 'camadas', 'emUso', 'nome', 'progresso', 'restanteMin', 'situacao']);
  assert.deepEqual([vivo.conexao, vivo.impressao.totalG], ['conectada', 85]);
  await a.mandar({ gcode_state: 'FINISH' });
  assert.equal((await a.chamar(PESSOA, 'GET', '/api/impressoes/pendentes')).dados.length, 1);
  await a.chamar(PESSOA, 'GET', '/api/impressoras');
  await a.chamar(PESSOA, 'GET', '/api/movimentacoes');
  const tela = (await a.admin('GET')).dados;
  assert.deepEqual(tela.local, { ip: IP, serie: SERIE, codigoSalvo: true, precisaCodigo: false, certificadoNovo: null });
  assert.equal((await a.admin('DELETE', '/codigo')).status, 200);
  const semCodigo = (await a.admin('GET')).dados;
  assert.deepEqual([semCodigo.modo, semCodigo.local.codigoSalvo, semCodigo.local.ip], ['nenhuma', false, IP]);

  const auditoria = (await a.chamar(ADMIN, 'GET', '/api/admin/auditoria')).dados as { acao: string; detalhe: string }[];
  semReservados(JSON.stringify(auditoria), 'A auditoria');
  assert.deepEqual([...new Set(auditoria.map((x) => `${x.acao}: ${x.detalhe}`))], ['Alterou a conexão da impressora: Impressora 1']);
  await a.cadastrarLocal();
  for (const arquivo of readdirSync(a.pasta)) {
    const bytes = readFileSync(join(a.pasta, arquivo));
    for (const s of [CODIGO, ACESSO, EMAIL]) assert.ok(!bytes.includes(s), `${arquivo} guarda "${s}" sem cifra`);
  }
});

test('falha ao gravar não derruba a leitura nem leva dados ao log', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  await a.cadastrarLocal();
  await a.ligar(estado('RUNNING', `Peça ${SERIE}`, 1));
  a.db.exec(`CREATE TRIGGER falha BEFORE INSERT ON impressao BEGIN SELECT RAISE(ABORT, '${CODIGO} ${IP}'); END`);
  const antes = a.registros.length;
  a.relogio.avancar(10_000);
  await a.sincronizar();
  // Cada leitura tenta de novo, então o aviso pode se repetir.
  assert.deepEqual([...new Set(a.registros.slice(antes))], ['"Acompanhamento da impressora 1: falha ao gravar"']);
  assert.equal(a.vivo().conexao, 'conectada');
  a.db.exec('DROP TRIGGER falha');
  await a.mandar({ mc_percent: 2 });
  await ate(() => a.linhas().length === 1, 'abertura depois da falha');
  await a.semBuscas();
});

describe('cadastro', () => {
  test('endereços, séries e códigos inválidos são recusados sem gravar', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    for (const ip of ['8.8.8.8', '127.0.0.1', IP_PROPRIO, '::1', 'impressora.local', '192.168.1.50:21', '']) {
      const r = await a.admin('PUT', '', { ...LOCAL, ip });
      assert.equal(r.status, 400, ip);
      assert.match(r.dados.erro, /^Informe um IPv4 da sua rede/);
    }
    const ruins = [
      { ...LOCAL, codigo: undefined }, { ...LOCAL, codigo: 'abc' }, { ...LOCAL, codigo: 'com\nquebra' }, { ...LOCAL, codigo: 'x'.repeat(33) },
      { ...LOCAL, serie: '../../etc' }, { ...LOCAL, serie: 'A/B/C/D/E/F' }, { ...LOCAL, serie: `${SERIE}#` }, { ...LOCAL, porta: 22 },
      { modo: 'nuvem', serie: SERIE }, { modo: 'outro' }, {},
    ];
    for (const corpo of ruins) assert.equal((await a.admin('PUT', '', corpo)).status, 400, JSON.stringify(corpo));
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM conexao_impressora').get()!.n, 0);
    assert.equal(a.sim.pedidos.length, 0);
    assert.equal((await a.admin('POST', '/teste')).status, 409);
  });

  test('excluir a impressora fecha a conexão dela', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(estado('IDLE', '', 0));
    assert.equal((await a.chamar(ADMIN, 'DELETE', '/api/admin/impressoras/1')).status, 200);
    await ate(() => a.sim.mqtt.vivas === 0, 'fim da conexão');
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM conexao_impressora').get()!.n, 0);
    a.relogio.avancar(3_600_000);
    assert.equal(a.sim.pedidos.length, 1);
  });
});

describe('testar conexão', () => {
  test('rede local: um resultado para cada parte, com a conexão que já existe', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(estado('IDLE', '', 0));
    const certo = (await a.admin('POST', '/teste')).dados;
    assert.deepEqual([certo.estado.ok, certo.ams.ok, certo.peso.ok, certo.certificadoNovo], [true, true, true, null]);
    await ate(() => a.sim.mqtt.vivas === 1, 'uma conexão só');

    a.sim.arquivos.codigo = 'outro';
    const semArquivos = (await a.admin('POST', '/teste')).dados;
    assert.deepEqual([semArquivos.estado.ok, semArquivos.peso.ok], [true, false]);
    assert.match(semArquivos.peso.texto, /não aceitou o código/);

    a.sim.mqtt.connack = 5;
    const recusada = (await a.admin('POST', '/teste')).dados;
    assert.deepEqual([recusada.estado.ok, recusada.ams.ok, recusada.peso.ok], [false, false, false]);
    assert.match(recusada.estado.texto, /recusado/);

    // Conecta e fica muda: 20 s. Um segundo teste ao mesmo tempo é recusado.
    Object.assign(a.sim.mqtt, { connack: 0, responde: false });
    const muda = a.admin('POST', '/teste');
    await ate(() => a.vivo().conexao === 'conectada', 'conexão');
    assert.equal((await a.admin('POST', '/teste')).status, 409);
    a.relogio.avancar(20_000);
    assert.match((await muda).dados.estado.texto, /não informou o estado/);
  });

  test('nuvem: consulta a lista uma vez', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    a.sim.nuvem.estado = estado('IDLE', '', 0);
    const r = (await a.admin('POST', '/teste')).dados;
    assert.deepEqual([r.estado.ok, r.ams.ok, r.peso.ok], [true, true, true]);
    assert.equal(a.nuvem.chamadas.tarefas, 1);
  });
});

describe('limite de tentativas', () => {
  /** Repete até ser barrado e devolve quantas passaram. */
  async function passaram(pedir: (i: number) => Promise<{ status: number }>) {
    for (let i = 0; i < 20; i++) if ((await pedir(i)).status === 429) return i;
    return Infinity;
  }
  const outroAdmin = (a: Ambiente) => {
    a.db.exec("INSERT INTO autorizado (email, papel, criado_em) VALUES ('outro@exemplo.test', 'admin', 'x')");
    return (rota: string, corpo: object) => a.chamar('outro@exemplo.test', 'POST', CONEXAO + rota, corpo);
  };

  test('envio do código: 3 em 15 min, por pessoa e por conta', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const pedir = (i: number) => a.admin('POST', '/nuvem/codigo', { email: `conta${i}@correio.test` });
    assert.equal(await passaram(pedir), 3);
    assert.equal(a.nuvem.chamadas.codigo, 3);
    t.mock.timers.tick(14 * 60_000);
    assert.equal((await pedir(0)).status, 429);
    t.mock.timers.tick(60_000);
    assert.equal((await pedir(9)).status, 200);

    // Outra pessoa, mesma conta: as maiúsculas não contam como conta diferente.
    const b = await criarAmbiente(t);
    const outro = outroAdmin(b);
    for (const email of [EMAIL, EMAIL.toUpperCase()]) assert.equal((await b.admin('POST', '/nuvem/codigo', { email })).status, 200);
    assert.equal((await outro('/nuvem/codigo', { email: EMAIL })).status, 200);
    const r = await outro('/nuvem/codigo', { email: EMAIL });
    assert.equal(r.status, 429);
    assert.match(r.dados.erro, /Aguarde 15 minutos/);
    assert.equal(b.nuvem.chamadas.codigo, 3);
  });

  test('login: 5 em 15 min, por pessoa e por conta; corpo inválido não gasta tentativa', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    a.nuvem.respostas.login = () => new Response('{}', { status: 400 });
    for (let i = 0; i < 10; i++) assert.equal((await a.admin('POST', '/nuvem/login', { email: EMAIL, codigo: 'com espaço' })).status, 400);
    assert.equal(await passaram(() => a.admin('POST', '/nuvem/login', { email: EMAIL, codigo: '000000' })), 5);
    assert.equal((await outroAdmin(a)('/nuvem/login', { email: EMAIL, codigo: '000000' })).status, 429);
    assert.equal(a.nuvem.chamadas.login, 5);
  });

  test('teste e lista de impressoras: 6 em 10 min, por impressora', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    a.sim.nuvem.connack = 5;
    assert.equal(await passaram(() => a.admin('POST', '/teste')), 6);
    assert.equal(a.sim.pedidos.length, 6);
    assert.equal(await passaram(() => a.admin('GET', '/nuvem/impressoras')), 6);
    assert.equal(await passaram(() => a.admin('PUT', '', { modo: 'nuvem', serie: OUTRA_SERIE })), 0);
    assert.equal(a.nuvem.chamadas.impressoras, 6);
  });
});

test('banco da versão anterior abre sem perder nada e já aceita a conexão', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  assert.equal((await a.chamar(PESSOA, 'POST', '/api/impressoras/1/consumo', { rolos: [{ filamentoId: rolo, gramas: 120 }] })).status, 201);
  const caminho = join(a.pasta, 'anterior.sqlite');
  a.db.exec(`VACUUM INTO '${caminho.replaceAll("'", "''")}'`);
  const NOVAS = ['impressao_consumo', 'impressao', 'conexao_impressora'];
  const antigo = abrirBanco(caminho);
  for (const n of NOVAS) antigo.exec(`DROP TABLE ${n}`);
  const retrato = (db: typeof antigo) =>
    db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((x) => x.name as string)
      .filter((n) => !NOVAS.includes(n))
      .map((n) => [n, db.prepare(`SELECT * FROM "${n}"`).all()]);
  const antes = retrato(antigo);
  assert.ok(antes.some(([n, linhas]) => n === 'movimentacao' && linhas!.length === 2));
  antigo.close();

  // Duas vezes: abrir de novo também não muda nada.
  for (let i = 0; i < 2; i++) {
    const db = abrirBanco(caminho);
    assert.deepEqual(retrato(db), antes);
    for (const n of NOVAS) assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${n}`).get()!.n, 0, n);
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((x) => ({ ...x })), [{ integrity_check: 'ok' }]);
    db.close();
  }
});
