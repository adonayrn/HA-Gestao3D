import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PENDENCIAS_MAX } from '../../compartilhado/nomes.ts';
import { type Ambiente, criarAmbiente, estado, PRAZO } from './ambiente.ts';
import { DE_OUTRO_APARELHO } from './certificados.ts';
import { assentar, ate, CODIGO, fatiado, IP, OUTRA_SERIE, placa } from './simulador.ts';

type Contexto = Parameters<typeof criarAmbiente>[0];
/** Ambiente ligado pela rede local, com a leitura informada. */
async function ligado(t: Contexto, inicial: object) {
  const a = await criarAmbiente(t);
  await a.cadastrarLocal();
  await a.ligar(inicial);
  return a;
}
/** Queda com volta em outro estado. */
async function cair(a: Ambiente, novo: object) {
  a.sim.mqtt.estado = novo;
  const [antes, pedidos] = [a.sim.mqtt.ligacoes.length, a.sim.pedidos.length];
  a.sim.mqtt.derrubar();
  await ate(() => a.vivo().conexao === 'sem_conexao', 'queda');
  // A espera cresce a cada queda seguida.
  while (a.sim.pedidos.length === pedidos) a.relogio.avancar(5000);
  await a.conectada(a.sim.mqtt, antes);
}
async function reiniciar(a: Ambiente, novo: object) {
  a.sim.mqtt.estado = novo;
  const antes = a.sim.mqtt.ligacoes.length;
  await a.reiniciarServidor();
  await a.conectada(a.sim.mqtt, antes);
}
const resumo = (a: Ambiente) => a.linhas().map((l) => [l.nome, l.situacao, l.resultado, l.progresso]);

describe('começo e fim', () => {
  test('impressão terminada antes da ativação não cria nada, nem com 3 reconexões e um reinício', PRAZO, async (t) => {
    const velha = estado('FINISH', 'Velha', 100, { subtask_id: '5' });
    const a = await ligado(t, velha);
    await a.confirmar();
    for (let i = 0; i < 3; i++) {
      await cair(a, velha);
      await a.confirmar();
    }
    await reiniciar(a, velha);
    await a.confirmar();
    assert.deepEqual(a.linhas(), []);
  });

  test('abre depois de 10 s estáveis, segue o progresso e vira uma pendência só', PRAZO, async (t) => {
    const a = await ligado(t, estado('FINISH', 'Velha', 100));
    // Preparar ainda traz o nome da anterior.
    await a.mandar({ gcode_state: 'PREPARE' });
    await a.confirmar();
    assert.deepEqual(a.linhas(), []);
    assert.equal(a.vivo().estado!.situacao, 'preparando');
    assert.equal(a.vivo().estado!.progresso, 0);

    // Cada dado em uma mensagem: nada é aberto com o nome errado.
    await a.mandar({ gcode_state: 'RUNNING' });
    a.relogio.avancar(9000);
    await a.mandar({ subtask_name: 'Nova' });
    a.relogio.avancar(9000);
    await a.mandar({ subtask_id: '77' });
    a.relogio.avancar(9999);
    await assentar();
    assert.deepEqual(a.linhas(), []);
    a.relogio.avancar(1);
    await ate(() => a.linhas().length, 'abertura');
    await a.mandar({ mc_percent: 40 });
    assert.deepEqual(resumo(a), [['Nova', 'andamento', '', 40]]);
    assert.deepEqual([a.linhas()[0]!.chave, a.linhas()[0]!.inicial], ['id:77', 0]);

    const fim = estado('FINISH', 'Nova', 100, { subtask_id: '77' });
    await a.mandar({ gcode_state: 'FINISH' });
    assert.deepEqual(resumo(a), [['Nova', 'pendente', 'concluida', 100]]);
    await a.semBuscas();
    for (let i = 0; i < 3; i++) await cair(a, fim);
    await reiniciar(a, fim);
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Nova', 'pendente', 'concluida', 100]]);
    assert.equal(a.pendentes().length, 1);
  });

  test('reinício e queda no meio continuam a mesma impressão', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 0));
    await a.confirmar();
    await a.mandar({ mc_percent: 30 });
    await reiniciar(a, estado('RUNNING', 'Peça', 45));
    await a.confirmar();
    await cair(a, estado('PAUSE', 'Peça', 60));
    await a.confirmar();
    // O fim aconteceu com o servidor desligado.
    await reiniciar(a, estado('FINISH', 'Peça', 100));
    await a.semBuscas();
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'concluida', 100]]);
  });

  test('ativada no meio: acompanha e guarda de onde começou', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 45));
    await a.confirmar();
    assert.equal(a.linhas()[0]!.inicial, 45);
    await a.mandar({ gcode_state: 'FINISH' });
    await a.semBuscas();
    assert.equal(a.pendentes()[0]!.progressoInicial, 45);
  });

  test('interrompida guarda o último progresso, mesmo que a impressora zere no fim', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 10));
    await a.confirmar();
    await a.mandar({ mc_percent: 37 }, { gcode_state: 'FAILED', mc_percent: 0 });
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'interrompida', 37]]);
  });

  test('parada por 5 s que volta é a mesma impressão; por 10 s, o fim fica incerto', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 20));
    await a.confirmar();
    await a.mandar({ gcode_state: 'IDLE' });
    a.relogio.avancar(5000);
    await a.mandar({ gcode_state: 'RUNNING', mc_percent: 21 });
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'andamento', '', 21]]);
    await a.mandar({ gcode_state: 'IDLE' });
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'incerto', 21]]);
  });

  test('situação desconhecida aparece na tela e não encerra', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 20));
    await a.confirmar();
    await a.mandar({ gcode_state: 'ALGO_NOVO' });
    await a.confirmar();
    assert.equal(a.vivo().estado!.situacao, 'desconhecida');
    assert.deepEqual(resumo(a), [['Peça', 'andamento', '', 20]]);
  });
});

describe('uma impressão ou duas', () => {
  test('mesmo nome em seguida, sem identificação ("0"): são duas', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 90));
    await a.confirmar();
    await a.mandar({ gcode_state: 'FINISH', mc_percent: 100 }, { gcode_state: 'PREPARE' }, { gcode_state: 'RUNNING', mc_percent: 0 });
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'concluida', 100], ['Peça', 'andamento', '', 0]]);
    const [x, y] = a.linhas();
    assert.notEqual(x!.chave, y!.chave);
    assert.ok([x, y].every((l) => l!.chave.startsWith('s:')));
  });

  test('mesmo nome com queda no meio: o progresso voltou, então é outra', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 90));
    await a.confirmar();
    await cair(a, estado('RUNNING', 'Peça', 5));
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'incerto', 90], ['Peça', 'andamento', '', 5]]);
  });

  test('outra começou durante a queda: a anterior fica com o fim incerto', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Primeira', 50, { subtask_id: '1' }));
    await a.confirmar();
    await cair(a, estado('RUNNING', 'Segunda', 70, { subtask_id: '2' }));
    assert.equal(a.linhas().length, 1, 'trocou antes de confirmar');
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Primeira', 'pendente', 'incerto', 50], ['Segunda', 'andamento', '', 70]]);
  });

  test('identificação que chega depois não duplica', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 1));
    await a.confirmar();
    await a.mandar({ subtask_id: '900' });
    await a.confirmar();
    assert.deepEqual(a.linhas().map((l) => l.chave), ['id:900']);
    await reiniciar(a, estado('RUNNING', 'Peça', 3, { subtask_id: '900' }));
    await a.confirmar();
    assert.equal(a.linhas().length, 1);
  });

  test('a mesma identificação não gera outra pendência depois de tratada', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 50, { subtask_id: '8' }));
    await a.confirmar();
    // Fim incerto e volta: é a mesma linha, que reabre.
    await a.mandar({ gcode_state: 'IDLE' });
    await a.confirmar();
    assert.equal(a.linhas()[0]!.situacao, 'pendente');
    await a.mandar({ gcode_state: 'RUNNING', mc_percent: 55 });
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'andamento', '', 55]]);
    await a.mandar({ gcode_state: 'FINISH' });
    await a.semBuscas();
    a.db.exec("UPDATE impressao SET situacao = 'registrada'");
    await reiniciar(a, estado('RUNNING', 'Peça', 60, { subtask_id: '8' }));
    await a.confirmar();
    await a.mandar({ gcode_state: 'FINISH' });
    assert.deepEqual(resumo(a), [['Peça', 'registrada', 'concluida', 100]]);
  });

  test('desligar a conexão no meio mantém a impressão, que é retomada depois', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 20));
    await a.confirmar();
    assert.equal((await a.admin('PUT', '', { modo: 'nenhuma' })).status, 200);
    assert.deepEqual([a.vivo().conexao, a.vivo().estado], ['desligada', null]);
    await ate(() => a.sim.mqtt.vivas === 0, 'fim da conexão');
    assert.deepEqual(resumo(a), [['Peça', 'andamento', '', 20]]);
    a.sim.mqtt.estado = estado('FINISH', 'Peça', 100);
    // Os dados da rede local continuam guardados.
    assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: '01A00TESTE0001' })).status, 200);
    await ate(() => a.linhas()[0]!.situacao === 'pendente', 'fim');
    await a.semBuscas();
    assert.equal(a.linhas().length, 1);
  });

  test('trocar o aparelho do cadastro não mistura as impressões', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 20));
    await a.confirmar();
    a.sim.mqtt.usar(DE_OUTRO_APARELHO);
    a.sim.mqtt.estado = estado('RUNNING', 'Peça', 30);
    const antes = a.sim.mqtt.ligacoes.length;
    assert.equal((await a.admin('PUT', '', { modo: 'local', ip: IP, serie: OUTRA_SERIE, codigo: CODIGO })).status, 200);
    await a.conectada(a.sim.mqtt, antes);
    await a.confirmar();
    assert.deepEqual(resumo(a), [['Peça', 'pendente', 'incerto', 20], ['Peça', 'andamento', '', 30]]);
  });

  test(`com ${PENDENCIAS_MAX} pendências, nova impressão não cria linha; a que está aberta ainda encerra`, PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Aberta', 10, { subtask_id: '1000' }));
    await a.confirmar();
    const inserir = a.db.prepare(
      `INSERT INTO impressao (impressora_id, chave, serie, nome, situacao, resultado, inicio_em, fim_em, progresso_inicial, progresso, desde)
       VALUES (1, ?, 'S', 'Antiga', 'pendente', 'concluida', 'x', 'y', 0, 100, 0)`,
    );
    for (let i = 1; i < PENDENCIAS_MAX; i++) inserir.run(`id:${i}`);
    // A aberta vira a última pendência, e a seguinte já não cabe.
    await a.mandar({ subtask_name: 'Seguinte', subtask_id: '1001' });
    await a.confirmar();
    assert.equal(a.pendentes().length, PENDENCIAS_MAX);
    assert.equal(a.linhas().length, PENDENCIAS_MAX);
    assert.ok(!a.linhas().some((l) => l.nome === 'Seguinte'));
    await a.mandar({ gcode_state: 'FINISH' });
    assert.equal(a.linhas().length, PENDENCIAS_MAX);

    // Com espaço, volta a acompanhar.
    a.db.exec("UPDATE impressao SET situacao = 'descartada' WHERE chave = 'id:1'");
    await a.mandar({ gcode_state: 'RUNNING', subtask_name: 'Terceira', subtask_id: '1002', mc_percent: 1 });
    await a.confirmar();
    assert.equal(a.linhas().at(-1)!.nome, 'Terceira');
  });
});

describe('peso pela rede local', () => {
  const gravar = (a: Ambiente, nome: string) =>
    a.sim.arquivos.itens.set(`/${nome}.gcode.3mf`, fatiado(placa(1, 7200, [{ id: 1, gramas: 85.4 }, { id: 2, cor: '#0000F0', gramas: 0.2 }]), placa(2, 60, [{ id: 1, gramas: 1 }])));
  const leituras = (a: Ambiente) => a.sim.pedidos.filter((p) => p.porta === 990).length;

  test('lido uma vez, no início, com a placa certa; a tela mostra os gramas por espaço', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    gravar(a, 'Peça');
    await a.ligar(estado('RUNNING', 'Peça', 0, { gcode_file: '/data/Metadata/plate_1.gcode' }));
    await a.confirmar();
    assert.deepEqual(a.vivo().impressao, { filamentos: [{ espaco: 1, gramas: 85 }, { espaco: 2, gramas: 1 }], totalG: 86 });
    await a.mandar({ mc_percent: 50 }, { mc_percent: 99 }, { gcode_state: 'FINISH' });
    await a.semBuscas();
    assert.equal(leituras(a), 1);
    assert.equal(a.pendentes()[0]!.tempoMin, 120);
    assert.ok(a.pendentes()[0]!.filamentos.every((f) => f.achadoPelaCor));
  });

  test('sem o arquivo no início, tenta mais uma vez no fim, com a relação de espaços do início', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    await a.cadastrarLocal();
    await a.ligar(estado('RUNNING', 'Peça', 0, { gcode_file: 'plate_1.gcode', ams_mapping: [3, 2] }));
    await a.confirmar();
    assert.equal(a.vivo().impressao, null);
    await a.mandar({ mc_percent: 50 });
    assert.equal(leituras(a), 1);
    gravar(a, 'Peça');
    await a.mandar({ gcode_state: 'FINISH' });
    await a.semBuscas();
    assert.equal(leituras(a), 2);
    assert.deepEqual(a.pendentes()[0]!.filamentos.map((f) => [f.espaco, f.previstoG, f.achadoPelaCor]), [[4, 85, false], [3, 1, false]]);
  });

  test('sem arquivo nenhum, a pendência fica sem gramas, para a pessoa preencher', PRAZO, async (t) => {
    const a = await ligado(t, estado('RUNNING', 'Peça', 0));
    await a.confirmar();
    await a.mandar({ gcode_state: 'FINISH' });
    await a.semBuscas();
    assert.deepEqual(a.pendentes()[0]!.filamentos, []);
    assert.equal(a.pendentes()[0]!.lendoPeso, false);
  });
});
