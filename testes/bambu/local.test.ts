import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { TLSSocket } from 'node:tls';
import { describe, test } from 'node:test';
import { salvarConexao } from '../../servidor/bambu/conexoes.ts';
import type { Bruto } from '../../servidor/bambu/estado.ts';
import { lerPesoLocal, testarArquivos, umPorVez } from '../../servidor/bambu/local.ts';
import { assinar, type Fim } from '../../servidor/bambu/mqtt.ts';
import { ADMIN, type Ambiente, autor, criarAmbiente, estado, SEGREDO, PRAZO } from './ambiente.ts';
import { DA_IMPRESSORA, DE_OUTRO_APARELHO, TROCADO } from './certificados.ts';
import { assentar, ate, CODIGO, fatiado, IP, pacote, placa, publicacao, RelogioFalso, SERIE } from './simulador.ts';

const digitalDe = (a: Ambiente) => a.db.prepare('SELECT local_digital AS d FROM conexao_impressora').get()!.d as string;
const umaPeca = fatiado(placa(1, 3600, [{ id: 1, gramas: 85.4 }]));
const PARADA = estado('IDLE', '', 0);

describe('certificado', () => {
  test('aparelho com outro nome no certificado: nenhum byte é enviado, e o sistema tenta de novo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    a.sim.mqtt.usar(DE_OUTRO_APARELHO);
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'sem_conexao', 'recusa');
    assert.match(a.vivo().aviso!, /não é esta impressora\. O código não foi enviado/);
    assert.equal(a.sim.mqtt.bytes, 0);
    assert.equal(digitalDe(a), '');
    // O roteador devolveu o IP à impressora.
    a.sim.mqtt.usar(DA_IMPRESSORA);
    a.sim.mqtt.estado = PARADA;
    a.relogio.avancar(5000);
    await ate(() => a.vivo().conexao === 'conectada', 'conexão');
    assert.deepEqual([a.sim.mqtt.atual.usuario, a.sim.mqtt.atual.senha], ['bblp', CODIGO]);
    assert.deepEqual(a.sim.mqtt.atual.topicos, [`device/${SERIE}/report`]);
  });

  test('certificado trocado: para sem enviar o código, até um administrador confirmar o último visto', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    const antiga = digitalDe(a);
    assert.match(antiga, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);

    a.sim.mqtt.usar(TROCADO);
    const bytes = a.sim.mqtt.bytes;
    await a.reiniciarServidor();
    await ate(() => a.vivo().conexao === 'certificado', 'parada');
    assert.equal(a.sim.mqtt.bytes, bytes);
    const pedidos = a.sim.pedidos.length;
    a.relogio.avancar(3_600_000);
    await assentar();
    assert.equal(a.sim.pedidos.length, pedidos, 'insistiu com o certificado trocado');

    const { dados } = await a.admin('GET');
    const nova = dados.local.certificadoNovo as string;
    assert.notEqual(nova, antiga);
    assert.equal((await a.admin('POST', '/certificado', { digital: antiga })).status, 409);
    assert.equal((await a.admin('POST', '/certificado', { digital: 'AA' })).status, 400);
    assert.equal(digitalDe(a), antiga);
    assert.equal((await a.admin('POST', '/certificado', { digital: nova })).status, 200);
    await ate(() => a.vivo().conexao === 'conectada', 'conexão depois de confirmar');
    assert.equal(digitalDe(a), nova);
    assert.equal((await a.admin('GET')).dados.local.certificadoNovo, null);
  });

  test('a impressão digital só é guardada depois de a impressora aceitar o código', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    a.sim.mqtt.connack = 5;
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'recusada', 'recusa');
    assert.equal(digitalDe(a), '');
  });

  test('mudar o IP ou a série apaga a impressão digital e exige o código', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    assert.notEqual(digitalDe(a), '');
    const base = { modo: 'local', ip: IP, serie: SERIE };
    for (const mudanca of [{ ip: '192.168.1.51' }, { serie: '01A00TESTE0002' }]) {
      const r = await a.admin('PUT', '', { ...base, ...mudanca });
      assert.equal(r.status, 400);
      assert.match(r.dados.erro, /^Digite o código de acesso/);
    }
    assert.notEqual(digitalDe(a), '');
    // Sem mudar nada, o código em branco mantém o atual.
    assert.equal((await a.admin('PUT', '', base)).status, 200);
    assert.notEqual(digitalDe(a), '');
    assert.equal((await a.admin('PUT', '', { ...base, ip: '192.168.1.51', codigo: 'outro-codigo' })).status, 200);
    assert.equal(digitalDe(a), '');
  });
});

describe('conexão', () => {
  test('espera de 5 s até 5 min entre as tentativas, e volta a 5 s depois de um minuto conectada', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    a.sim.foraDoAr = true;
    a.acompanhamento.iniciar();
    const esperas = [5, 10, 20, 40, 80, 160, 300, 300];
    for (const [i, s] of esperas.entries()) {
      await ate(() => a.sim.clientes[i]?.closed && a.vivo().conexao === 'sem_conexao', `falha ${i + 1}`);
      await assentar();
      a.relogio.avancar(s * 1000 - 1);
      await assentar();
      assert.equal(a.sim.pedidos.length, i + 1, `tentou antes de ${s} s`);
      if (i === esperas.length - 1) a.sim.foraDoAr = false;
      a.sim.mqtt.estado = PARADA;
      a.relogio.avancar(1);
      await ate(() => a.sim.pedidos.length === i + 2, `tentativa depois de ${s} s`);
    }
    await ate(() => a.vivo().estado, 'conexão');
    assert.equal(a.vivo().aviso, null);
    await a.passar(60_000);
    a.sim.mqtt.derrubar();
    await ate(() => a.vivo().conexao === 'sem_conexao', 'queda');
    assert.ok(a.vivo().lidoEm, 'a hora da última leitura continua na tela');
    a.relogio.avancar(5000);
    await ate(() => a.vivo().conexao === 'conectada', 'volta em 5 s');
    // Uma conexão por impressora.
    assert.equal(a.sim.mqtt.vivas, 1);
  });

  test('acesso recusado: para e avisa, sem insistir, até salvar de novo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    for (const recusa of [{ connack: 5, suback: 0 }, { connack: 0, suback: 0x80 }]) {
      Object.assign(a.sim.mqtt, recusa);
      void a.acompanhamento.reiniciar(1);
      await ate(() => a.vivo().conexao === 'recusada', 'recusa');
      const pedidos = a.sim.pedidos.length;
      a.relogio.avancar(24 * 3_600_000);
      await assentar();
      assert.equal(a.sim.pedidos.length, pedidos);
      assert.match(a.vivo().aviso!, /^Acesso recusado/);
    }
    Object.assign(a.sim.mqtt, { connack: 0, suback: 0, estado: PARADA });
    assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: SERIE })).status, 200);
    await ate(() => a.vivo().conexao === 'conectada', 'conexão');
  });

  test('servidor da impressora ocupado (3) é queda, não recusa', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    a.sim.mqtt.connack = 3;
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'sem_conexao', 'queda');
    a.sim.mqtt.connack = 0;
    a.relogio.avancar(5000);
    await ate(() => a.vivo().conexao === 'conectada', 'nova tentativa');
  });

  test('vigia: 5 min sem mensagem, um pedido; sem resposta em 30 s, avisa e mantém o canal', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    const pedidos = () => a.sim.mqtt.publicados.length;
    assert.equal(pedidos(), 1);
    a.sim.mqtt.responde = false;
    await a.passar(280_000);
    assert.equal(pedidos(), 1);
    await a.passar(20_000);
    await ate(() => pedidos() === 2, 'pedido depois de 5 min');
    assert.equal(a.vivo().conexao, 'conectada');
    await a.passar(40_000);
    assert.equal(a.vivo().conexao, 'sem_conexao');
    assert.equal(a.sim.mqtt.vivas, 1);
    await a.passar(240_000);
    assert.equal(pedidos(), 2, 'pediu de novo antes de 5 min');
    await a.passar(40_000);
    await ate(() => pedidos() === 3, 'segundo pedido');
    // Qualquer mensagem tira o aviso, no mesmo canal.
    await a.mandar({ mc_percent: 0 });
    assert.equal(a.vivo().conexao, 'conectada');
    assert.equal(a.sim.mqtt.ligacoes.length, 1);
  });

  test('60 s sem nenhum byte: a conexão é dada como caída', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    a.relogio.avancar(60_000);
    await ate(() => a.vivo().conexao === 'sem_conexao', 'queda');
  });

  test('trocar BETTER_AUTH_SECRET: abre, não envia nada e pede os dados de novo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    const rolo = a.rolo(500);
    const pedidos = a.sim.pedidos.length;
    await a.reiniciarServidor('outro-segredo-de-teste'.padEnd(40, 'y'));
    assert.equal(a.vivo().conexao, 'dados');
    assert.equal(a.sim.pedidos.length, pedidos);
    const { dados } = await a.admin('GET');
    assert.deepEqual([dados.local.codigoSalvo, dados.local.precisaCodigo, dados.local.ip], [false, true, IP]);
    assert.equal((await a.chamar(ADMIN, 'GET', '/api/filamentos')).dados.find((f: { id: number }) => f.id === rolo).saldoG, 500);
    assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: SERIE })).status, 400);
    assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: SERIE, codigo: CODIGO })).status, 200);
    await ate(() => a.vivo().conexao === 'conectada', 'conexão');
  });

  test('IP que passou a ser o deste computador não recebe conexão', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    a.deps.enderecosProprios = () => [IP];
    a.acompanhamento.iniciar();
    await ate(() => a.vivo().conexao === 'sem_conexao', 'recusa');
    assert.equal(a.sim.pedidos.length, 0);
  });
});

describe('mensagens MQTT', () => {
  test('divididas, coladas, inválidas e de outro tópico', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(estado('RUNNING', 'Peça', 10));
    const topico = `device/${SERIE}/report`;
    const de = (print: object) => publicacao(topico, JSON.stringify({ print }));
    // Uma mensagem em pedaços de um byte e, depois, três no mesmo pedaço.
    for (const byte of de({ mc_percent: 11 })) a.sim.mqtt.mandarBruto(Buffer.from([byte]));
    await ate(() => a.vivo().estado!.progresso === 11, 'mensagem dividida');
    a.sim.mqtt.mandarBruto(Buffer.concat([de({ mc_percent: 12 }), de({ layer_num: 5 }), de({ total_layer_num: 50 })]));
    await ate(() => a.vivo().estado!.camadas === 50, 'mensagens coladas');
    assert.deepEqual([a.vivo().estado!.progresso, a.vivo().estado!.camada], [12, 5]);

    a.sim.mqtt.mandarBruto(publicacao(topico, '{"print": {"mc_percent": 9'));
    a.sim.mqtt.mandarBruto(publicacao(topico, ''));
    a.sim.mqtt.mandarBruto(publicacao(topico, '[1,2]'));
    a.sim.mqtt.mandarBruto(pacote(0x30, Buffer.from([0xff, 0xff, 1])));
    a.sim.mqtt.mandarBruto(publicacao('device/01A00OUTRA0009/report', '{"print":{"mc_percent":99}}'));
    await a.sincronizar();
    assert.equal(a.vivo().estado!.progresso, 12);
    assert.equal(a.sim.mqtt.ligacoes.length, 1, 'mensagem inválida derrubou a conexão');
  });

  test('tamanho anunciado acima do limite encerra sem esperar o conteúdo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    for (const cabecalho of [[0x30, 0xff, 0xff, 0xff, 0x7f], [0x30, 0xff, 0xff, 0xff, 0xff, 0x01]]) {
      a.sim.mqtt.estado = PARADA;
      await a.reiniciarServidor();
      await ate(() => a.vivo().estado, 'conexão');
      a.sim.mqtt.mandarBruto(Buffer.from(cabecalho));
      await ate(() => a.vivo().conexao === 'sem_conexao', 'encerramento');
    }
  });

  /** Canal sem rede, para controlar cada byte. */
  function canalFalso() {
    const escritos: Buffer[] = [];
    const lidas: Bruto[] = [];
    const fins: Fim[] = [];
    let aceitas = 0;
    const canal = Object.assign(new EventEmitter(), { destroyed: false, write: (b: Buffer) => escritos.push(b), destroy: () => (canal.destroyed = true) });
    assinar({
      canal: canal as unknown as TLSSocket, serie: SERIE, usuario: 'bblp', senha: CODIGO, relogio: new RelogioFalso(),
      aoAceitar: () => void aceitas++, aoLer: (b) => void lidas.push(b), aoFim: (f) => void fins.push(f),
    });
    const pedidos = () => escritos.filter((b) => b.includes('pushall')).length;
    return { canal, lidas, fins, pedidos, chegar: (...b: number[]) => canal.emit('data', Buffer.from(b)), aceitas: () => aceitas };
  }
  const [CONNACK, SUBACK] = [[0x20, 2, 0, 0], [0x90, 3, 0, 1, 0]];

  test('confirmações fora de ordem ou repetidas encerram, sem novos pedidos', () => {
    const casos: [string, number[][], number][] = [
      ['assinatura antes da entrada', [SUBACK], 0],
      ['entrada repetida', [CONNACK, CONNACK], 0],
      ['assinatura repetida', [CONNACK, SUBACK, SUBACK], 1],
      ['entrada depois da assinatura', [CONNACK, SUBACK, CONNACK], 1],
      ['muitas assinaturas no mesmo pedaço', [CONNACK, Array.from({ length: 1000 }, () => SUBACK).flat()], 1],
      ['mensagem antes da entrada', [[...publicacao(`device/${SERIE}/report`, '{"print":{"mc_percent":1}}')]], 0],
    ];
    for (const [nome, pacotes, pedidos] of casos) {
      const c = canalFalso();
      for (const p of pacotes) c.chegar(...p);
      assert.deepEqual([c.fins, c.canal.destroyed, c.pedidos(), c.aceitas(), c.lidas.length], [['invalido'], true, pedidos, pedidos, 0], nome);
      c.chegar(...SUBACK);
      assert.equal(c.pedidos(), pedidos, nome);
    }
  });

  test('mensagem grande em pedaços de um byte é lida certa e em tempo curto', () => {
    const c = canalFalso();
    c.chegar(...CONNACK);
    c.chegar(...SUBACK);
    const grande = publicacao(`device/${SERIE}/report`, JSON.stringify({ lixo: 'x'.repeat(500_000), print: { mc_percent: 73, subtask_name: 'Fim' } }));
    const inicio = performance.now();
    for (let i = 0; i < grande.length; i++) c.canal.emit('data', grande.subarray(i, i + 1));
    const durou = performance.now() - inicio;
    assert.deepEqual([c.lidas.length, c.lidas[0]!.mc_percent, c.lidas[0]!.subtask_name, c.fins.length], [1, 73, 'Fim', 0]);
    // Copiar tudo a cada byte passaria de 100 GB e levaria dezenas de segundos.
    assert.ok(durou < 3000, `${Math.round(durou)} ms`);
  });
});

describe('arquivos da impressora', () => {
  async function comDigital(t: Parameters<typeof criarAmbiente>[0]) {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(PARADA);
    a.sim.arquivos.itens.set('/cache/Peça_1.gcode.3mf', umaPeca);
    const alvo = { ip: IP, serie: SERIE, digital: digitalDe(a) };
    return { a, ftp: a.sim.arquivos, alvo, ler: (l = { nome: 'Peça/1', placa: 1 as number | null }) => lerPesoLocal(a.deps, alvo, CODIGO, l) };
  }

  test('lê o peso, ignora o IP anunciado e retoma a sessão', PRAZO, async (t) => {
    const { a, ftp, ler } = await comDigital(t);
    const r = await ler();
    assert.deepEqual(r, { tempoMin: 60, filamentos: [{ indice: 0, material: 'PLA', corHex: '#fa0000', gramas: 85.4 }] });
    assert.deepEqual([...new Set(a.sim.pedidos.map((p) => p.host))], [IP]);
    assert.ok(ftp.retomadas.every(Boolean));
    assert.equal(await ler({ nome: 'Outra', placa: 1 }), null);
    assert.equal(await testarArquivos(a.deps, { ip: IP, serie: SERIE, digital: digitalDe(a) }, CODIGO), 1);
  });

  test('sem a impressão digital guardada, nem conecta', PRAZO, async (t) => {
    const { a, alvo } = await comDigital(t);
    const pedidos = a.sim.pedidos.length;
    await assert.rejects(lerPesoLocal(a.deps, { ...alvo, digital: '' }, CODIGO, { nome: 'Peça/1', placa: 1 }));
    assert.equal(a.sim.pedidos.length, pedidos);
  });

  test('porta de arquivos com outro certificado: o código não é enviado', PRAZO, async (t) => {
    const { ftp, ler } = await comDigital(t);
    for (const [certificado, erro] of [[TROCADO, /certificado dos arquivos é diferente/], [DE_OUTRO_APARELHO, /não é esta impressora/]] as const) {
      ftp.usar(certificado);
      await assert.rejects(ler(), erro);
    }
    assert.equal(ftp.bytes, 0);
  });

  test('canal de dados: outro certificado é recusado; o mesmo, sem retomar a sessão, é aceito', PRAZO, async (t) => {
    const { ftp, ler } = await comDigital(t);
    for (const certificado of [TROCADO, DE_OUTRO_APARELHO]) {
      ftp.dados = { certificado, mesmaSessao: false };
      await assert.rejects(ler(), /veio de outro aparelho/);
    }
    ftp.dados = { certificado: DA_IMPRESSORA, mesmaSessao: false };
    ftp.retomadas = [];
    assert.ok(await ler());
    assert.deepEqual(ftp.retomadas, [false, false, false]);
  });

  test('canal de dados sem certificado só vale com a sessão retomada', PRAZO, async (t) => {
    const { a, ftp, ler } = await comDigital(t);
    const semCertificado = (s: TLSSocket) => void (s.getPeerCertificate = (() => ({})) as typeof s.getPeerCertificate);
    a.sim.aoAbrirDados = semCertificado;
    assert.ok(await ler());
    ftp.dados = { certificado: DA_IMPRESSORA, mesmaSessao: false };
    await assert.rejects(ler(), /veio de outro aparelho/);
  });

  test('respostas estranhas e nomes com quebra de linha não viram comando', PRAZO, async (t) => {
    const { a, ftp, ler } = await comDigital(t);
    for (const passivo of ['227 ok (9,9,9,9,0,22)\r\n', '227 ok (9,9,9,9,999,1)\r\n', '227 nada\r\n']) {
      ftp.passivo = () => passivo;
      const dados = a.sim.pedidos.length;
      await assert.rejects(ler(), /inesperado/);
      assert.deepEqual(a.sim.pedidos.slice(dados).map((p) => p.porta), [990]);
    }
    ftp.passivo = null;
    ftp.comandos = [];
    await ler({ nome: 'x\r\nDELE Peça', placa: 1 });
    assert.ok(!ftp.comandos.some((c) => c.startsWith('DELE')));
  });

  test('limites: resposta sem fim, lista de nomes e arquivo grandes demais', PRAZO, async (t) => {
    const { a, ftp, ler } = await comDigital(t);
    ftp.passivo = () => 'x'.repeat(9 * 1024);
    await assert.rejects(ler(), /encerrou o acesso/);
    ftp.passivo = null;

    ftp.itens.set('/cache/Peça_1.gcode.3mf', Buffer.alloc(81 * 1024 * 1024));
    await assert.rejects(ler(), /grande demais/);

    for (let i = 0; i < 12_000; i++) ftp.itens.set(`/cache/${'n'.repeat(90)}${i}.3mf`, Buffer.alloc(0));
    await assert.rejects(ler(), /grande demais/);
    assert.equal(a.vivo().conexao, 'conectada');
  });

  test('impressora muda depois de aceitar a conexão: desiste em 10 s', PRAZO, async (t) => {
    const { a, ftp, ler } = await comDigital(t);
    ftp.passivo = () => '';
    const lendo = assert.rejects(ler(), /não responderam/);
    await ate(() => ftp.comandos.at(-1) === 'PASV', 'pedido');
    await assentar();
    a.relogio.avancar(10_000);
    await lendo;
  });

  test('transferência que goteja: o prazo total encerra a busca e libera a próxima, de outra impressora', PRAZO, async (t) => {
    const { a, ftp } = await comDigital(t);
    let gotejando: TLSSocket | null = null;
    ftp.aoBaixar = (s) => (gotejando = s);
    let cliente: TLSSocket | undefined;
    a.sim.aoAbrirDados = (s) => (cliente = s);
    await a.mandar(estado('RUNNING', 'Peça/1', 1));
    a.relogio.avancar(10_000);
    const primeira = await ate(() => a.linhas()[0], 'impressão aberta');
    await ate(() => gotejando, 'transferência');

    // Outra impressora entra na fila enquanto a primeira goteja.
    a.db.exec(`INSERT INTO impressora (nome, valores, ams) SELECT 'Impressora 2', valores, 4 FROM impressora WHERE id = 1`);
    await salvarConexao(a.db, SEGREDO, autor, 2, { modo: 'local', ip: IP, serie: SERIE, codigo: CODIGO }, []);
    a.sim.mqtt.estado = estado('RUNNING', 'Peça/1', 1);
    void a.acompanhamento.reiniciar(2);
    await ate(() => a.acompanhamento.aoVivo(2).estado, 'segunda impressora');
    await assentar();

    let segundos = 0;
    await a.passar(290_000, 10_000, async () => {
      segundos += 10;
      const chegou = new Promise((ok) => cliente!.once('data', ok));
      gotejando!.write('x');
      await chegou;
    });
    assert.equal(segundos, 290);
    const segunda = a.linhas()[1]!;
    assert.equal(a.acompanhamento.lendoPeso(primeira.id), true);
    assert.equal(a.acompanhamento.lendoPeso(segunda.id), true);
    assert.equal(cliente!.destroyed, false);

    ftp.aoBaixar = null;
    const comGotas = cliente!;
    // A última gota chegou há 10 s: quem encerra é o prazo total, e não o de transferência parada (15 s).
    a.relogio.avancar(10_000);
    await ate(() => comGotas.destroyed, 'fim do canal de dados');
    await ate(() => !a.acompanhamento.lendoPeso(primeira.id), 'fim da primeira busca');
    await ate(() => a.acompanhamento.aoVivo(2).impressao, 'peso da segunda impressora');
    assert.equal(a.acompanhamento.aoVivo(2).impressao!.totalG, 85);
    assert.equal(a.vivo().impressao, null);
  });

  for (const [nome, mudar, esperado] of [
    ['removido', (a: Ambiente) => a.admin('DELETE', '/codigo'), []],
    ['trocado', (a: Ambiente) => a.admin('PUT', '', { modo: 'local', ip: IP, serie: SERIE, codigo: 'codigo-novo-88' }), ['PASS codigo-novo-88']],
  ] as const) {
    test(`código ${nome} enquanto a busca espera a vez: o antigo não é enviado`, PRAZO, async (t) => {
      const { a, ftp } = await comDigital(t);
      ftp.codigo = 'codigo-novo-88';
      let liberar = () => {};
      const ocupada = umPorVez(() => new Promise<void>((ok) => (liberar = ok)));
      await a.mandar(estado('RUNNING', 'Peça/1', 1));
      a.relogio.avancar(10_000);
      const { id } = await ate(() => a.linhas()[0], 'impressão aberta');
      await assentar();
      assert.equal(a.acompanhamento.lendoPeso(id), true);
      assert.equal((await mudar(a)).status, 200);
      liberar();
      await ocupada;
      await a.semBuscas();
      assert.deepEqual(ftp.comandos.filter((c) => c.startsWith('PASS')), esperado);
    });
  }
});

test('encerrar no meio de uma transferência fecha tudo', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  await a.cadastrarLocal();
  a.sim.arquivos.itens.set('/Peça.3mf', umaPeca);
  let parada = false;
  a.sim.arquivos.aoBaixar = () => (parada = true);
  await a.ligar(estado('RUNNING', 'Peça', 1));
  a.relogio.avancar(10_000);
  await ate(() => parada, 'transferência');
  // O encerramento e a ausência de esperas são conferidos ao fim de todo teste.
});
