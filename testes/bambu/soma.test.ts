import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizar } from '../../servidor/bambu/estado.ts';
import * as impressoes from '../../servidor/bambu/impressoes.ts';
import { type Ambiente, criarAmbiente, PESSOA, PRAZO } from './ambiente.ts';
import { SERIE } from './simulador.ts';

let numero = 0;
/** Impressão terminada. Cada filamento: gramas e espaço. */
async function impressao(a: Ambiente, nome: string, filamentos: [number, number][], resultado: impressoes.Resultado = 'concluida', progresso = 0) {
  const leitura = { ...normalizar({}), nome, subtaskId: `soma-${++numero}`, progresso };
  const id = (await impressoes.abrir(a.db, { impressoraId: 1, serie: SERIE, leitura, agora: '2026-12-22T10:00:00.000Z' }))!;
  await impressoes.guardarFilamentos(
    a.db,
    id,
    filamentos.map(([gramas, espaco], indice) => ({
      indice, gramas, espaco, material: 'PLA', corHex: '#fa0000', externo: false, achadoPelaCor: false,
    })),
    60,
  );
  await impressoes.encerrar(a.db, id, resultado, '2026-12-22T12:00:00.000Z');
  return id;
}
interface Pendente { id: number; filamentos: { filamentoId: number; sugeridoG: number }[] }
const pendentes = async (a: Ambiente): Promise<Pendente[]> => (await a.chamar(PESSOA, 'GET', '/api/impressoes/pendentes')).dados;
const soma = async (a: Ambiente, rolo: number) =>
  (await pendentes(a)).flatMap((p) => p.filamentos).filter((f) => f.filamentoId === rolo).reduce((s, f) => s + f.sugeridoG, 0);
const tirar = (a: Ambiente, filamentoId: number, gramas: number, acumuladoG?: number, registradoG = 0) =>
  a.chamar(PESSOA, 'POST', '/api/impressoras/1/retirada', { filamentoId, gramas, acumuladoG, registradoG });
const situacao = (a: Ambiente, id: number) => a.db.prepare('SELECT situacao FROM impressao WHERE id = ?').get(id)!.situacao;
const detalhes = async (a: Ambiente) =>
  (await a.chamar(PESSOA, 'GET', '/api/movimentacoes?tipo=consumo')).dados.itens.map((m: { detalhe: string; deltaG: number }) => [m.detalhe, m.deltaG]);

test('as impressões somam sem mexer no estoque, e a retirada dá baixa de cada uma', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  const primeira = await impressao(a, 'Um', [[85, 1]]);
  const segunda = await impressao(a, 'Dois', [[40, 1]]);
  assert.deepEqual([await soma(a, rolo), a.saldo(rolo)], [125, 1000]);

  const r = await tirar(a, rolo, 125, 125);
  assert.equal(r.status, 201);
  assert.deepEqual([r.dados.ids.length, r.dados.dispensados, r.dados.saldoG, a.saldo(rolo)], [2, [], 875, 875]);
  assert.deepEqual(await detalhes(a), [['Impressão: Dois', -40], ['Impressão: Um', -85]]);
  assert.deepEqual([situacao(a, primeira), situacao(a, segunda), await pendentes(a)], ['registrada', 'registrada', []]);
});

test('informar mais ou menos que a soma: vale o que a pessoa digitou', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  await impressao(a, 'Um', [[85, 1]]);
  await impressao(a, 'Dois', [[40, 1]]);
  assert.equal((await tirar(a, rolo, 130, 125)).status, 201);
  assert.equal(a.saldo(rolo), 870);
  assert.deepEqual((await detalhes(a))[0], ['Ao tirar de Impressora 1', -5]);

  const outro = a.rolo(1000, 2);
  await impressao(a, 'Três', [[85, 2]]);
  const quarta = await impressao(a, 'Quatro', [[40, 2]]);
  const menos = await tirar(a, outro, 60, 125);
  assert.deepEqual([a.saldo(outro), menos.dados.dispensados], [940, [{ impressaoId: quarta, indices: [0] }]]);
  assert.deepEqual([situacao(a, quarta), await pendentes(a)], ['descartada', []]);
});

test('informar 0 dispensa a soma, e desfazer traz o rolo e a soma de volta', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  for (const [nome, g] of [['Um', 85], ['Dois', 40]] as const) await impressao(a, nome, [[g, 1]]);
  for (const gramas of [0, 60, 125]) {
    const { dados } = await tirar(a, rolo, gramas, 125);
    assert.deepEqual([a.saldo(rolo), await pendentes(a)], [1000 - gramas, []]);
    const volta = { filamentoId: rolo, espaco: 1, desde: dados.desde, estornar: dados.ids, dispensados: dados.dispensados };
    assert.equal((await a.chamar(PESSOA, 'POST', '/api/impressoras/1/rolos', volta)).status, 201);
    assert.deepEqual([a.saldo(rolo), await soma(a, rolo)], [1000, 125], `desfazer ${gramas} g`);
  }
});

test('impressão com dois rolos: cada um dá baixa quando sai', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const [x, y] = [a.rolo(1000, 1), a.rolo(1000, 2)];
  const id = await impressao(a, 'Duas cores', [[50, 1], [20, 2]]);
  assert.equal((await tirar(a, x, 50, 50)).status, 201);
  assert.deepEqual([situacao(a, id), await soma(a, x), await soma(a, y)], ['pendente', 0, 20]);
  assert.equal((await tirar(a, y, 20, 20)).status, 201);
  assert.deepEqual([situacao(a, id), a.saldo(x), a.saldo(y)], ['registrada', 950, 980]);
});

test('a soma mudou com a janela aberta: recusa e não grava nada', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  await impressao(a, 'Um', [[85, 1]]);
  await impressao(a, 'Dois', [[40, 1]]);
  const r = await tirar(a, rolo, 85, 85);
  assert.equal(r.status, 409);
  assert.match(r.dados.erro, /já somou 125 g/);
  assert.deepEqual([a.saldo(rolo), await soma(a, rolo)], [1000, 125]);
  // Sem saldo para tudo, também não grava parte.
  const pouco = a.rolo(50, 2);
  await impressao(a, 'Três', [[30, 2]]);
  await impressao(a, 'Quatro', [[30, 2]]);
  assert.equal((await tirar(a, pouco, 60, 60)).status, 409);
  assert.deepEqual([a.saldo(pouco), await soma(a, pouco)], [50, 60]);
});

test('consumo digitado à parte é descontado uma vez só, mesmo com várias impressões somadas', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  await impressao(a, 'Um', [[85, 1]]);
  await impressao(a, 'Dois', [[40, 1]]);
  const manual = { rolos: [{ filamentoId: rolo, gramas: 100, registradoG: 0 }] };
  assert.equal((await a.chamar(PESSOA, 'POST', '/api/impressoras/1/consumo', manual)).status, 201);
  assert.equal(await soma(a, rolo), 25);
  assert.equal((await tirar(a, rolo, 25, 25, 100)).status, 201);
  assert.deepEqual([a.saldo(rolo), await pendentes(a)], [875, []]);
});

test('cancelada soma a parte impressa; rolo de outra impressora não é aceito', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000, 1);
  await impressao(a, 'Um', [[100, 1]], 'interrompida', 40);
  assert.equal(await soma(a, rolo), 40);
  assert.equal((await tirar(a, rolo, 40, 40)).status, 201);
  assert.equal((await tirar(a, rolo, 0, 0)).status, 409);
  for (const errado of [-1, 1.5]) assert.equal((await tirar(a, rolo, 0, errado)).status, 400);
  const forjado = { filamentoId: rolo, espaco: 1, dispensados: [{ impressaoId: 1, indices: [0] }] };
  assert.equal((await a.chamar(PESSOA, 'POST', '/api/impressoras/1/rolos', forjado)).status, 409);
});
