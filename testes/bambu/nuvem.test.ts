import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { criarNuvem } from '../../servidor/bambu/nuvem.ts';
import { ADMIN, type Ambiente, criarAmbiente, estado, PRAZO } from './ambiente.ts';
import { DA_IMPRESSORA } from './certificados.ts';
import { ACESSO, EMAIL, json, pagina } from './nuvem.ts';
import { assentar, ate, fatiado, IP, NUVEM_MQTT, placa, SERIE } from './simulador.ts';

const DIA = 86_400_000;
const PARADA = estado('IDLE', '', 0);
const tarefa = (a: Ambiente, resto: object = {}) => ({
  id: 77, deviceId: SERIE, title: 'Peça', weight: 86.4, costTime: 5400, startTime: new Date(a.relogio.agora()).toISOString(),
  amsDetailMapping: [
    { ams: 3, filamentType: 'PLA', targetColor: 'FA0000FF', sourceColor: 'FA0000FF', weight: 85.4 },
    { ams: 0, filamentType: 'PETG', targetColor: '00A000FF', sourceColor: '00A000FF', weight: 0.4 },
  ],
  ...resto,
});
const entrar = (a: Ambiente, email = EMAIL, codigo = '123456') => a.admin('POST', '/nuvem/login', { email, codigo });
/** Nenhuma resposta 401: a tela encerraria a sessão de quem usa o sistema. */
const conferirErro = (r: { status: number; dados: { erro: string } }, status: number, texto: RegExp) => {
  assert.equal(r.status, status, r.dados.erro);
  assert.match(r.dados.erro, texto);
};

describe('conta', () => {
  test('código, login e escolha da impressora, sem mudar o modo antes da hora', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    assert.equal((await a.admin('POST', '/nuvem/codigo', { email: EMAIL })).status, 200);
    const r = await entrar(a);
    assert.equal(r.status, 201);
    assert.deepEqual([r.dados.email, r.dados.impressoras], ['f•••@c•••.test', [{ serie: SERIE, nome: 'A1 da sala', modelo: 'A1' }]]);
    assert.equal(Math.round((Date.parse(r.dados.expiraEm) - a.relogio.agora()) / DIA), 90);
    assert.deepEqual(a.nuvem.pedidos.map((p) => [p.rota, p.metodo, p.corpo, p.autorizacao]), [
      ['codigo', 'POST', { email: EMAIL, type: 'codeLogin' }, null],
      ['login', 'POST', { account: EMAIL, code: '123456' }, null],
      ['impressoras', 'GET', null, `Bearer ${ACESSO}`],
    ]);
    assert.equal((await a.admin('GET')).dados.modo, 'nenhuma');
    assert.equal(a.sim.pedidos.length, 0);

    conferirErro(await a.admin('PUT', '', { modo: 'nuvem', serie: '01A00ALHEIA0001' }), 400, /não está na conta/);
    a.sim.nuvem.estado = PARADA;
    assert.equal((await a.admin('PUT', '', { modo: 'nuvem', serie: SERIE })).status, 200);
    await ate(() => a.vivo().estado, 'leitura pela nuvem');
    assert.deepEqual([a.sim.nuvem.atual.usuario, a.sim.nuvem.atual.senha], ['u_123456', ACESSO]);
    const { nuvem } = (await a.admin('GET')).dados;
    assert.deepEqual([nuvem.conectada, nuvem.precisaEntrar, nuvem.serie, nuvem.email], [true, false, SERIE, 'f•••@c•••.test']);

    assert.equal((await a.admin('DELETE', '/nuvem')).status, 200);
    const depois = (await a.admin('GET')).dados;
    assert.deepEqual([depois.modo, depois.nuvem], ['nenhuma', { email: '', expiraEm: '', serie: '', conectada: false, precisaEntrar: false }]);
    await ate(() => a.sim.nuvem.vivas === 0, 'fim da conexão');
  });

  test('sem o nome de usuário no acesso, pergunta à nuvem; sem prazo, valem 90 dias', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    a.nuvem.respostas.login = () => json({ accessToken: 'acesso-em-outro-formato' });
    const r = await entrar(a);
    assert.equal(r.status, 201);
    assert.equal(Math.round((Date.parse(r.dados.expiraEm) - a.relogio.agora()) / DIA), 90);
    assert.equal(a.db.prepare('SELECT nuvem_usuario AS u FROM conexao_impressora').get()!.u, 'u_987654');
    a.nuvem.respostas.preferencia = () => json({ uid: '1/../x' });
    conferirErro(await entrar(a), 409, /não respondeu/);
  });

  test('código errado, duas etapas, bloqueio e respostas estranhas: explica, para e não guarda nada', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    // O segredo no corpo do erro da nuvem não pode voltar para a tela nem ir ao log.
    const eco = { error: `${EMAIL} ${ACESSO} ${SERIE}` };
    const casos: [() => Response, number, RegExp][] = [
      [() => json(eco, 400), 400, /^Código não aceito/],
      [() => json(eco, 401), 400, /^Código não aceito/],
      [() => json({ accessToken: '', loginType: 'verifyCode' }), 400, /^Código não aceito/],
      [() => json({ accessToken: '', loginType: 'tfa', tfaKey: 'x' }), 409, /duas etapas/],
      [() => json(eco, 403), 409, /bloqueou o acesso/],
      [() => json(eco, 429), 409, /bloqueou o acesso/],
      [() => pagina(200), 409, /bloqueou o acesso/],
      [() => pagina(503), 409, /bloqueou o acesso/],
      [() => json(eco, 500), 409, /não respondeu/],
      [() => new Response('{"accessToken":', { status: 200 }), 409, /não respondeu/],
      [() => json([1, 2]), 409, /não respondeu/],
      [() => json({ accessToken: `com espaço ${'x'.repeat(9000)}` }), 400, /^Código não aceito/],
      [() => new Response('x'.repeat(3 * 1024 * 1024)), 409, /não respondeu/],
      [() => { throw new Error(`falha com ${EMAIL} e ${ACESSO}`); }, 409, /não respondeu/],
    ];
    // Direto na nuvem: pelas rotas, o limite de tentativas pararia o teste.
    for (const [resposta, status, texto] of casos) {
      a.nuvem.respostas.login = resposta;
      const antes = a.nuvem.chamadas.login;
      const nova = criarNuvem(a.deps);
      await assert.rejects(nova.entrar(EMAIL, '123456'), (e: Error & { status: number; cause?: unknown }) => {
        conferirErro({ status: e.status, dados: { erro: e.message } }, status, texto);
        assert.equal(e.cause, undefined);
        return true;
      });
      assert.equal(a.nuvem.chamadas.login, antes + 1, 'insistiu');
    }
    a.nuvem.respostas.login = () => json(eco, 401);
    conferirErro(await entrar(a), 400, /^Código não aceito/);
    a.nuvem.respostas.login = () => json({ loginType: 'tfa' });
    conferirErro(await entrar(a), 409, /duas etapas/);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM conexao_impressora').get()!.n, 0);
  });

  test('redirecionamento não é seguido, e a nuvem muda desiste em 15 s', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    a.nuvem.respostas.codigo = () => new Response('', { status: 302, headers: { location: 'https://mal.test/' } });
    conferirErro(await a.admin('POST', '/nuvem/codigo', { email: EMAIL }), 409, /não respondeu/);
    assert.deepEqual(a.nuvem.desvios, []);

    // Os cabeçalhos chegam, e o corpo nunca termina.
    a.deps.buscar = (_, o) =>
      Promise.resolve(new Response(new ReadableStream({ start: (c) => o!.signal!.addEventListener('abort', () => c.error(new Error('abortado'))) })));
    const resposta = a.admin('POST', '/nuvem/codigo', { email: 'outro@correio.test' });
    await ate(() => a.relogio.pendentes, 'pedido');
    await assentar();
    a.relogio.avancar(15_000);
    conferirErro(await resposta, 409, /não respondeu/);
  });

  test('lista de impressoras: itens estranhos são ignorados, e acesso recusado não é 401', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    a.nuvem.aparelhos.push({ dev_id: 'curta' }, { dev_id: '<script>alert(1)' }, null as unknown as object, { dev_id: '01A00SEMNOME01' });
    const r = await a.admin('GET', '/nuvem/impressoras');
    assert.deepEqual(r.dados.map((i: { serie: string }) => i.serie), [SERIE, '01A00SEMNOME01']);
    assert.deepEqual(Object.keys(r.dados[0]).sort(), ['modelo', 'nome', 'serie']);
    a.nuvem.respostas.impressoras = () => json({}, 401);
    conferirErro(await a.admin('GET', '/nuvem/impressoras'), 409, /venceu/);
  });
});

describe('MQTT da nuvem', () => {
  test('certificado de autoridade desconhecida ou de outro nome: nada é enviado', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    a.sim.nuvemConfiavel = false;
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'sem_conexao', 'recusa');
    a.sim.nuvemConfiavel = true;
    a.sim.nuvem.usar(DA_IMPRESSORA);
    a.relogio.avancar(5000);
    await ate(() => a.sim.clientes[1]?.closed, 'segunda recusa');
    assert.equal(a.sim.nuvem.bytes, 0);
    assert.deepEqual(a.sim.pedidos.map((p) => [p.host, p.porta]), [[NUVEM_MQTT, 8883], [NUVEM_MQTT, 8883]]);
  });

  test('acesso recusado: para e avisa; entrar de novo retoma a leitura', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    a.sim.nuvem.connack = 5;
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'recusada', 'recusa');
    a.relogio.avancar(DIA);
    await assentar();
    assert.equal(a.sim.pedidos.length, 1);
    Object.assign(a.sim.nuvem, { connack: 0, estado: PARADA });
    assert.equal((await entrar(a)).status, 201);
    await ate(() => a.vivo().conexao === 'conectada', 'conexão');
    assert.equal((await a.admin('GET')).dados.nuvem.serie, SERIE);
  });

  test('vencimento: avisa a partir de 7 dias, para ao vencer e não conecta vencida', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem(new Date(a.relogio.agora() + 7 * DIA + 60_000).toISOString());
    await a.ligar(PARADA, a.sim.nuvem);
    assert.equal(a.vivo().nuvemVence, null);
    await a.passar(60_000);
    assert.ok(a.vivo().nuvemVence);

    a.db.prepare('UPDATE conexao_impressora SET nuvem_expira_em = ?').run(new Date(a.relogio.agora() + 90_000).toISOString());
    const antes = a.sim.nuvem.ligacoes.length;
    void a.acompanhamento.reiniciar(1);
    await a.conectada(a.sim.nuvem, antes);
    await a.passar(60_000);
    assert.equal(a.vivo().conexao, 'conectada');
    await a.passar(60_000);
    assert.equal(a.vivo().conexao, 'vencida');
    assert.match(a.vivo().aviso!, /venceu/);
    await ate(() => a.sim.nuvem.vivas === 0, 'fim da conexão');
    const pedidos = a.sim.pedidos.length;
    await a.reiniciarServidor();
    a.relogio.avancar(DIA);
    await assentar();
    assert.deepEqual([a.vivo().conexao, a.sim.pedidos.length], ['vencida', pedidos]);

    a.db.exec("UPDATE conexao_impressora SET nuvem_expira_em = '2026-01-01T00:00:00.000Z'");
    const tela = (await a.admin('GET')).dados.nuvem;
    assert.deepEqual([tela.conectada, tela.precisaEntrar], [false, true]);
    conferirErro(await a.admin('GET', '/nuvem/impressoras'), 409, /venceu/);
    conferirErro(await a.admin('PUT', '', { modo: 'nuvem', serie: SERIE }), 409, /venceu/);
  });

  test('trocar BETTER_AUTH_SECRET pede para entrar de novo, sem enviar nada', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    await a.reiniciarServidor('outro-segredo-de-teste'.padEnd(40, 'y'));
    assert.equal(a.vivo().conexao, 'dados');
    assert.equal(a.sim.pedidos.length, 0);
    const { nuvem } = (await a.admin('GET')).dados;
    assert.deepEqual([nuvem.conectada, nuvem.precisaEntrar], [false, true]);
    conferirErro(await a.admin('GET', '/nuvem/impressoras'), 400, /Conecte a conta/);
  });
});

describe('peso pela nuvem', () => {
  /** Impressão inteira, com muitas leituras no meio. */
  async function imprimir(a: Ambiente) {
    await a.confirmar(a.sim.nuvem);
    for (let p = 5; p < 100; p += 5) a.sim.nuvem.mandar({ mc_percent: p, layer_num: p });
    await a.sincronizar(a.sim.nuvem);
    await a.passar(600_000);
    const noMeio = a.nuvem.chamadas.tarefas;
    a.sim.nuvem.mandar({ gcode_state: 'FINISH', mc_percent: 100 });
    await a.sincronizar(a.sim.nuvem);
    await a.semBuscas();
    // Depois do fim, nem reconectar nem listar pendências consulta de novo.
    const antes = a.sim.nuvem.ligacoes.length;
    a.sim.nuvem.estado = estado('FINISH', 'Peça', 100, { subtask_id: '77' });
    await a.reiniciarServidor();
    await a.conectada(a.sim.nuvem, antes);
    await a.confirmar(a.sim.nuvem);
    await a.chamar(ADMIN, 'GET', '/api/impressoes/pendentes');
    return [noMeio, a.nuvem.chamadas.tarefas];
  }
  async function comNuvem(t: Parameters<typeof criarAmbiente>[0], resto: object = {}) {
    const a = await criarAmbiente(t);
    await a.cadastrarNuvem();
    await a.ligar(estado('RUNNING', 'Peça', 1, { subtask_id: '77', ...resto }), a.sim.nuvem);
    return a;
  }

  test('achado no início: uma consulta só, com o espaço que a nuvem informa', PRAZO, async (t) => {
    const a = await comNuvem(t);
    a.nuvem.tarefas = [tarefa(a, { id: 78, weight: 1, amsDetailMapping: [] }), tarefa(a, { deviceId: '01A00ALHEIA0001', weight: 5 }), tarefa(a)];
    assert.deepEqual(await imprimir(a), [1, 1]);
    const [p] = a.pendentes();
    assert.deepEqual(p!.filamentos.map((f) => [f.espaco, f.previstoG, f.achadoPelaCor]), [[4, 85, false], [1, 1, false]]);
    assert.equal(p!.tempoMin, 90);
  });

  test('ausente no início: mais uma consulta no fim, e nenhuma além dessas', PRAZO, async (t) => {
    const a = await comNuvem(t);
    assert.deepEqual(await imprimir(a), [1, 2]);
    assert.deepEqual(a.pendentes()[0]!.filamentos, []);
  });

  test('nuvem fora do ar: a pendência existe do mesmo jeito, sem insistir', PRAZO, async (t) => {
    const a = await comNuvem(t);
    a.nuvem.respostas.tarefas = () => json({}, 500);
    assert.deepEqual(await imprimir(a), [1, 2]);
    assert.equal(a.linhas()[0]!.resultado, 'concluida');
  });

  test('sem identificação, vale o mesmo nome com início próximo; longe dele, não', PRAZO, async (t) => {
    const a = await comNuvem(t, { subtask_id: '0' });
    a.nuvem.tarefas = [tarefa(a, { id: 1, startTime: new Date(a.relogio.agora() - 40 * 60_000).toISOString() })];
    await a.confirmar(a.sim.nuvem);
    assert.equal(a.vivo().impressao, null);
    a.nuvem.tarefas.push(tarefa(a, { id: 2, amsDetailMapping: null, weight: '12.6' }));
    a.sim.nuvem.mandar({ gcode_state: 'FINISH' });
    await a.sincronizar(a.sim.nuvem);
    await a.semBuscas();
    // Sem a divisão por espaço, fica o total, e a pessoa escolhe o rolo.
    assert.deepEqual(a.pendentes()[0]!.filamentos.map((f) => [f.previstoG, f.espaco]), [[13, null]]);
  });
});

test('trocar da rede local para a nuvem e de volta, no meio, mantém uma impressão só', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  await a.cadastrarNuvem();
  await a.cadastrarLocal();
  a.sim.arquivos.itens.set('/Peça.3mf', fatiado(placa(1, 60, [{ id: 1, gramas: 85.4 }])));
  await a.ligar(estado('RUNNING', 'Peça', 10, { subtask_id: '77' }));
  await a.confirmar();
  assert.equal(a.vivo().via, 'local');
  a.sim.nuvem.estado = estado('RUNNING', 'Peça', 40, { subtask_id: '77' });
  assert.equal((await a.admin('PUT', '', { modo: 'nuvem', serie: SERIE })).status, 200);
  await a.conectada(a.sim.nuvem, 0);
  await a.confirmar(a.sim.nuvem);
  assert.equal(a.vivo().via, 'nuvem');
  await ate(() => a.sim.mqtt.vivas === 0, 'fim da conexão local');
  assert.deepEqual(a.linhas().map((l) => [l.situacao, l.progresso]), [['andamento', 40]]);

  // De volta, sem digitar o código: os dados da rede local ficaram guardados.
  const antes = a.sim.mqtt.ligacoes.length;
  a.sim.mqtt.estado = estado('FINISH', 'Peça', 100, { subtask_id: '77' });
  assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: SERIE })).status, 200);
  await a.conectada(a.sim.mqtt, antes);
  await a.confirmar();
  assert.deepEqual(a.linhas().map((l) => [l.situacao, l.resultado]), [['pendente', 'concluida']]);
  assert.equal(a.pendentes().length, 1);
  // O peso já tinha vindo do arquivo.
  assert.equal(a.nuvem.chamadas.tarefas, 0);

  // Uma falha não faz o sistema trocar de caminho sozinho.
  a.sim.foraDoAr = true;
  a.sim.mqtt.derrubar();
  await ate(() => a.vivo().conexao === 'sem_conexao', 'queda');
  const pedidos = a.sim.pedidos.length;
  a.relogio.avancar(5000);
  await ate(() => a.sim.clientes.at(-1)!.closed, 'nova tentativa');
  assert.deepEqual(a.sim.pedidos.slice(pedidos).map((p) => p.host), [IP]);
});
