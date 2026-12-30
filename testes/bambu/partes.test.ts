import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { distribuir } from '../../servidor/bambu/espacos.ts';
import { type Bruto, completo, juntar, lerMensagem, normalizar } from '../../servidor/bambu/estado.ts';
import { lerFatiamento } from '../../servidor/bambu/fatiamento.ts';
import { ipAceito } from '../../servidor/bambu/local.ts';
import { mascarar } from '../../servidor/bambu/nuvem.ts';
import { cifrar, decifrar } from '../../servidor/bambu/segredos.ts';
import type { Leitura, Peso } from '../../servidor/bambu/tipos.ts';
import { AMS } from './ambiente.ts';
import { fatiado, placa, soltar, zip } from './simulador.ts';

const ler = (...prints: unknown[]) => normalizar(prints.reduce<Bruto>((b, print) => juntar(b, lerMensagem({ print }) ?? {}), {}));

describe('cifra', () => {
  const [s, outro] = ['a'.repeat(40), 'b'.repeat(40)];
  test('ida e volta, com texto diferente a cada gravação', () => {
    const [x, y] = [cifrar(s, 1, 'codigo', 'çódigo-123'), cifrar(s, 1, 'codigo', 'çódigo-123')];
    assert.notEqual(x, y);
    assert.ok(!Buffer.from(x.slice(3), 'base64url').includes('digo-123'));
    assert.deepEqual([x, y].map((g) => decifrar(s, 1, 'codigo', g)), ['çódigo-123', 'çódigo-123']);
  });
  test('outra chave, outra impressora ou outro tipo de segredo não abrem', () => {
    const x = cifrar(s, 1, 'codigo', 'abc');
    assert.equal(decifrar(outro, 1, 'codigo', x), null);
    assert.equal(decifrar(s, 2, 'codigo', x), null);
    assert.equal(decifrar(s, 1, 'acesso', x), null);
  });
  test('qualquer byte adulterado, corte ou texto estranho dá nulo, sem erro', () => {
    const x = cifrar(s, 1, 'codigo', 'abc');
    const bytes = Buffer.from(x.slice(3), 'base64url');
    for (let i = 0; i < bytes.length; i++) {
      const b = Buffer.from(bytes);
      b[i]! ^= 1;
      assert.equal(decifrar(s, 1, 'codigo', `v1.${b.toString('base64url')}`), null, `byte ${i}`);
      assert.equal(decifrar(s, 1, 'codigo', `v1.${bytes.subarray(0, i).toString('base64url')}`), null, `corte ${i}`);
    }
    for (const ruim of ['', 'v1.', 'v2.abc', 'abc', x.slice(3)]) assert.equal(decifrar(s, 1, 'codigo', ruim), null);
  });
});

test('só IPv4 de rede privada, escrito de um jeito só, e nunca o próprio computador', () => {
  for (const ip of ['10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.0.10']) assert.ok(ipAceito(ip, ['192.168.0.2']), ip);
  const ruins = [
    '192.168.0.2', '127.0.0.1', '0.0.0.0', '8.8.8.8', '172.15.0.1', '172.32.0.1', '192.169.0.1', '169.254.1.1', '100.64.0.1', '224.0.0.1',
    '255.255.255.255', '::1', '::ffff:192.168.0.10', 'fe80::1', 'localhost', '', '192.168.0', '192.168.0.256', '192.168.0.010', '0xC0.168.0.1',
    '192.168.0.10:80', '192.168.0.10 ', '192.168.0.10\n', '3232235530', '192.168.0.10.example.com', '-10.0.0.1',
  ];
  for (const ip of ruins) assert.equal(ipAceito(ip, ['192.168.0.2']), false, JSON.stringify(ip));
});

test('o e-mail mascarado não revela a conta nem o provedor', () => {
  assert.equal(mascarar('fulano.silva@correio.test'), 'f•••@c•••.test');
});

describe('estado', () => {
  test('mensagens parciais se somam e a posição 0 vira o espaço 1', () => {
    const l = ler(
      { gcode_state: 'RUNNING', ams: AMS },
      { subtask_name: 'Peça' },
      { mc_percent: '42', layer_num: 3, total_layer_num: 90, mc_remaining_time: 61 },
      { ams: { tray_now: '3', ams: [{ id: '0', tray: [{ id: '1', tray_color: '00FF00FF' }] }] } },
    );
    assert.deepEqual([l.situacao, l.nome, l.progresso, l.camada, l.camadas, l.restanteMin, l.emUso], ['imprimindo', 'Peça', 42, 3, 90, 61, 4]);
    assert.deepEqual(l.ams, [
      { espaco: 1, material: 'PLA', corHex: '#fa0000' },
      { espaco: 2, material: 'PLA', corHex: '#00ff00' },
      { espaco: 3, material: 'PETG', corHex: '#00a000' },
      { espaco: 4, material: '', corHex: '' },
    ]);
  });
  test('espaço que esvazia perde o material, e a segunda unidade começa no espaço 5', () => {
    const l = ler({ ams: AMS }, { ams: { ams: [{ id: 0, tray: [{ id: 0 }] }, { id: 1, tray: [{ id: 0, tray_type: 'ABS' }] }] } });
    assert.equal(l.ams[0]!.material, '');
    assert.deepEqual([l.ams[4]!.espaco, l.ams[4]!.material], [5, 'ABS']);
  });
  test('carretel externo e número desconhecido não viram espaço', () => {
    assert.equal(ler({ ams: { tray_now: '254' } }).emUso, 'externo');
    for (const tray_now of ['255', 80, 'x']) assert.equal(ler({ ams: { tray_now } }).emUso, null);
    assert.equal(ler({}).emUso, null);
  });
  test('todas as situações, e a desconhecida sem erro', () => {
    const casos = {
      PREPARE: 'preparando', RUNNING: 'imprimindo', PAUSE: 'pausada', FINISH: 'concluida', FAILED: 'interrompida', IDLE: 'parada',
      NOVA: 'desconhecida', constructor: 'desconhecida', '': 'desconhecida',
    };
    for (const [g, esperada] of Object.entries(casos)) assert.equal(ler({ gcode_state: g }).situacao, esperada, g);
  });
  test('um campo inválido some sem derrubar os outros nem apagar o que se sabia', () => {
    const l = ler(
      { mc_percent: 40 },
      { gcode_state: 'RUNNING', subtask_name: 'Boa', mc_percent: 101, layer_num: -1, total_layer_num: 'x', mc_remaining_time: 1.5, ams: 'nada', ams_mapping: ['a'] },
    );
    assert.deepEqual([l.nome, l.progresso, l.camada, l.camadas, l.restanteMin, l.mapa, l.ams], ['Boa', 40, null, null, null, null, []]);
  });
  test('sem "print" ou fora do formato não é estado', () => {
    for (const m of [null, 1, 'x', [], {}, { print: null }, { print: 'x' }, { info: { gcode_state: 'RUNNING' } }]) assert.equal(lerMensagem(m), null);
  });
  test('nome com caracteres de controle ou enorme é limpo e cortado', () => {
    assert.equal(ler({ subtask_name: ' a\u0000b\r\n\u202ec\u001b[31m ' }).nome, 'abc[31m');
    assert.equal(ler({ subtask_name: 'é'.repeat(100_000) }).nome.length, 120);
    assert.ok(ler({ subtask_name: `${'a'.repeat(119)}😀` }).nome.isWellFormed());
  });
  test('identificação "0", vazia ou fora do formato quer dizer "sem identificação"', () => {
    for (const v of ['0', 0, '', '000', 'abc', '1'.repeat(31), -1, 1.5, null]) assert.equal(ler({ subtask_id: v }).subtaskId, '', String(v));
    assert.equal(ler({ subtask_id: 77 }).subtaskId, '77');
    // Outra numeração: usá-la criaria duas chaves para a mesma impressão.
    assert.equal(ler({ task_id: '55' }).subtaskId, '');
  });
  test('campos desconhecidos e listas gigantes são descartados, sem mudar protótipos', () => {
    const b = lerMensagem(JSON.parse('{"print":{"gcode_state":"IDLE","__proto__":{"poluido":1},"lixo":"x"}}'))!;
    assert.deepEqual(Object.entries(b).filter(([, v]) => v !== undefined), [['gcode_state', 'IDLE']]);
    assert.equal((b as Record<string, unknown>).poluido, undefined);
    const muitos = Array.from({ length: 5000 }, (_, id) => ({ id, tray: Array.from({ length: 50 }, (_, n) => ({ id: n, tray_type: 'PLA' })) }));
    assert.equal(ler({ ams: { ams: muitos } }).ams.length, 16);
  });
  test('só está completo com situação, nome e progresso', () => {
    const l = (p: object) => completo(juntar({}, lerMensagem({ print: p })!));
    assert.equal(l({ gcode_state: 'RUNNING', subtask_name: 'a' }), false);
    assert.equal(l({ gcode_state: 'RUNNING', mc_percent: 1 }), false);
    assert.equal(l({ gcode_state: 'RUNNING', subtask_name: 'a', mc_percent: 0 }), true);
  });
});

describe('peso no arquivo .3mf', () => {
  const p1 = placa(1, 3600, [{ id: 1, gramas: 85.4 }, { id: 3, tipo: 'PETG', cor: '#00A000FF', gramas: 0.3 }]);
  const p2 = placa(2, 600, [{ id: 1, gramas: 10 }]);
  const config = (conteudo: string | Buffer, metodo: 0 | 8 = 8) => soltar(zip({ 'Metadata/slice_info.config': conteudo }, metodo));

  test('usa a placa informada; sem saber qual é, não soma', async () => {
    const arquivo = soltar(fatiado(p1, p2));
    assert.deepEqual(await lerFatiamento(arquivo, 2), { tempoMin: 10, filamentos: [{ indice: 0, material: 'PLA', corHex: '#fa0000', gramas: 10 }] });
    assert.equal(await lerFatiamento(arquivo, null), null);
    assert.equal(await lerFatiamento(arquivo, 9), null);
    const unica = await lerFatiamento(soltar(fatiado(p1)), null);
    assert.deepEqual(unica!.filamentos.map((f) => [f.indice, f.material, f.corHex, f.gramas]), [[0, 'PLA', '#fa0000', 85.4], [2, 'PETG', '#00a000', 0.3]]);
  });
  test('arquivo sem a configuração não tem peso; o que não é zip dá erro', async () => {
    assert.equal(await lerFatiamento(soltar(zip({ 'outro.txt': 'x' })), 1), null);
    await assert.rejects(async () => lerFatiamento(new ArrayBuffer(0), 1));
    await assert.rejects(async () => lerFatiamento(soltar(Buffer.from('não é um zip'.repeat(10))), 1));
  });
  test('gramas negativos, absurdos ou em texto são recusados', async () => {
    for (const gramas of ['-5', '1e9', 'NaN', 'abc', 'Infinity']) {
      await assert.rejects(async () => lerFatiamento(soltar(fatiado(placa(1, 60, [{ id: 1, gramas }]))), 1), gramas);
    }
  });
  test('conteúdo que cresce além de 2 MB é recusado, comprimido ou não', async () => {
    for (const metodo of [0, 8] as const) {
      await assert.rejects(async () => lerFatiamento(config(Buffer.alloc(3 * 1024 * 1024, ' '), metodo), 1), /grande demais/);
    }
    // 200 MB que cabem em 200 KB: para antes de abrir tudo.
    await assert.rejects(async () => lerFatiamento(config(Buffer.alloc(200 * 1024 * 1024)), 1), /grande demais/);
  });
  test('texto feito para travar expressões é lido em tempo curto', async () => {
    const TAMANHO = 1_900_000;
    const ruins = ['<plate>', '<filament ', '<', 'key="index" value="', ' id="', '<plate>\n<metadata key="', '<plate><filament ']
      .map((t) => t.repeat(Math.floor(TAMANHO / t.length)));
    ruins.push(`<plate>${'<filament '.repeat(180_000)}`, `<plate><filament ${' '.repeat(TAMANHO)}`, `<plate><filament id="${'1'.repeat(TAMANHO)}`);
    for (const texto of ruins) {
      const arquivo = config(texto);
      const inicio = performance.now();
      await lerFatiamento(arquivo, 1).catch(() => null);
      const durou = performance.now() - inicio;
      assert.ok(durou < 1500, `${texto.slice(0, 30)}: ${Math.round(durou)} ms`);
    }
  });
});

describe('espaço de cada filamento', () => {
  const l = (resto: Partial<Leitura> = {}): Leitura => ({ ...ler({ ams: AMS }), ...resto });
  const peso = (resto: Partial<Peso> = {}): Peso => ({ indice: 0, material: 'PLA', corHex: '#fa0000', gramas: 10, ...resto });
  const um = (p: Partial<Peso>, leitura = l()) => distribuir([peso(p)], leitura)[0]!;

  test('o que a nuvem ou a impressora informa vale mais que a cor: posição 3 é o espaço 4', () => {
    assert.deepEqual([um({ posicaoAms: 3 }).espaco, um({ posicaoAms: 3 }).achadoPelaCor], [4, false]);
    assert.equal(um({}, l({ mapa: [1] })).espaco, 2);
    assert.equal(um({ indice: 2 }, l({ mapa: [-1, -1, 2] })).espaco, 3);
  });
  test('carretel externo não tem espaço', () => {
    for (const posicaoAms of [254, 255]) assert.deepEqual([um({ posicaoAms }).espaco, um({ posicaoAms }).externo], [null, true]);
  });
  test('sem informação, acha pelo material e pela cor mais próxima, e diz que foi assim', () => {
    const f = um({ corHex: '#f01010', material: 'PLA Basic' });
    assert.deepEqual([f.espaco, f.achadoPelaCor], [1, true]);
    assert.equal(um({ posicaoAms: -1 }).espaco, 1);
  });
  test('cor longe, outro material, sem cor ou dúvida entre dois espaços: a pessoa escolhe', () => {
    for (const p of [{ corHex: '#ffffff' }, { material: 'ABS' }, { corHex: '' }, { material: '' }]) assert.equal(um(p).espaco, null);
    const parecidos = l({ ams: [{ espaco: 1, material: 'PLA', corHex: '#fa0000' }, { espaco: 2, material: 'PLA', corHex: '#f00505' }] });
    assert.deepEqual([um({}, parecidos).espaco, um({}, parecidos).achadoPelaCor], [null, false]);
  });
  test('dois filamentos no mesmo espaço achado pela cor: nenhum fica com ele', () => {
    assert.deepEqual(distribuir([peso(), peso({ indice: 1, corHex: '#f80000' })], l()).map((f) => f.espaco), [null, null]);
  });
  test('gramas inteiros: entre 0 e 1 vira 1, e zero sai da lista', () => {
    const g = (gramas: number) => distribuir([peso({ gramas })], l()).map((f) => f.gramas);
    assert.deepEqual([0, 0.01, 0.99, 1.4, 1.5, 85.4].map(g), [[], [1], [1], [1], [2], [85]]);
  });
});
