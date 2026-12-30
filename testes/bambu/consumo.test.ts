import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as impressoes from '../../servidor/bambu/impressoes.ts';
import { normalizar } from '../../servidor/bambu/estado.ts';
import type { FilamentoPrevisto } from '../../servidor/bambu/tipos.ts';
import { ADMIN, type Ambiente, criarAmbiente, PESSOA, PRAZO } from './ambiente.ts';
import { SERIE } from './simulador.ts';

const filamento = (indice: number, gramas: number, espaco: number | null, resto: Partial<FilamentoPrevisto> = {}): FilamentoPrevisto => ({
  indice, gramas, espaco, material: 'PLA', corHex: '#fa0000', externo: false, achadoPelaCor: false, ...resto,
});
let numero = 0;
async function abrir(a: Ambiente, filamentos: FilamentoPrevisto[], progresso = 0) {
  const leitura = { ...normalizar({}), nome: 'Peça', subtaskId: String(++numero), progresso };
  const id = (await impressoes.abrir(a.db, { impressoraId: 1, serie: SERIE, leitura, agora: '2026-12-22T10:00:00.000Z' }))!;
  if (filamentos.length) await impressoes.guardarFilamentos(a.db, id, filamentos, 60);
  return id;
}
async function pendente(a: Ambiente, filamentos: FilamentoPrevisto[], resultado: impressoes.Resultado = 'concluida', progresso = 0) {
  const id = await abrir(a, filamentos, progresso);
  await impressoes.encerrar(a.db, id, resultado, '2026-12-22T12:00:00.000Z');
  return id;
}
const lista = async (a: Ambiente) => (await a.chamar(PESSOA, 'GET', '/api/impressoes/pendentes')).dados;
const registrar = (a: Ambiente, id: number, rolos: object[]) => a.chamar(PESSOA, 'POST', `/api/impressoes/${id}/consumo`, { rolos });
const item = (filamentoId: number, gramas: number, indices: number[], registradoG = 0) => ({ filamentoId, gramas, indices, registradoG });
const estornar = (a: Ambiente, id: number) => a.chamar(PESSOA, 'POST', `/api/movimentacoes/${id}/estorno`);

describe('registrar', () => {
  test('um rolo: a sugestão vem pronta, e só a confirmação mexe no estoque', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await pendente(a, [filamento(0, 85, 1)]);
    const [p] = await lista(a);
    assert.deepEqual([p.id, p.nome, p.impressora, p.resultado, p.reaberta, p.lendoPeso], [id, 'Peça', 'Impressora 1', 'concluida', false, false]);
    assert.deepEqual([p.filamentos[0].filamentoId, p.filamentos[0].previstoG, p.filamentos[0].sugeridoG], [rolo, 85, 85]);
    assert.equal(a.saldo(rolo), 1000);

    // A pessoa pode corrigir os gramas.
    const r = await registrar(a, id, [item(rolo, 90, [0])]);
    assert.equal(r.status, 201);
    assert.equal(a.saldo(rolo), 910);
    assert.deepEqual(await lista(a), []);
    const [m] = (await a.chamar(PESSOA, 'GET', '/api/movimentacoes')).dados.itens ?? (await a.chamar(PESSOA, 'GET', '/api/movimentacoes')).dados;
    assert.deepEqual([m.id, m.tipo, m.deltaG, m.detalhe], [r.dados.ids[0], 'consumo', -90, 'Impressão: Peça']);
    // O consumo entra na conta do rolo que está na impressora: tirar o rolo não desconta de novo.
    const impressora = (await a.chamar(PESSOA, 'GET', '/api/impressoras')).dados[0];
    assert.equal(impressora.rolos[0].registradoG, 90);
  });

  test('vários rolos: todos ou nenhum', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const [x, y] = [a.rolo(1000, 1), a.rolo(30, 2)];
    const id = await pendente(a, [filamento(0, 40, 1), filamento(1, 31, 2)]);
    const falta = await registrar(a, id, [item(x, 40, [0]), item(y, 31, [1])]);
    assert.equal(falta.status, 409);
    assert.match(falta.dados.erro, /saldo|estoque|restam|disponíve/i);
    assert.deepEqual([a.saldo(x), a.saldo(y), (await lista(a)).length], [1000, 30, 1]);
    assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM impressao_consumo').get()!.n, 0);
    const certo = await registrar(a, id, [item(x, 40, [0]), item(y, 30, [1])]);
    assert.equal(certo.dados.ids.length, 2);
    assert.deepEqual([a.saldo(x), a.saldo(y)], [960, 0]);
  });

  test('duas pessoas ao mesmo tempo: só a primeira grava', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await pendente(a, [filamento(0, 85, 1)]);
    const r = await Promise.all([1, 2, 3].map(() => registrar(a, id, [item(rolo, 85, [0])])));
    assert.deepEqual(r.map((x) => x.status).sort(), [201, 409, 409]);
    assert.match(r.find((x) => x.status === 409)!.dados.erro, /já foi registrado ou descartado/);
    assert.equal(a.saldo(rolo), 915);
  });

  test('consumo digitado à parte durante a impressão: é descontado da sugestão e conferido', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await abrir(a, [filamento(0, 85, 1)]);
    const manual = await a.chamar(PESSOA, 'POST', '/api/impressoras/1/consumo', { rolos: [{ filamentoId: rolo, gramas: 50, registradoG: 0 }] });
    assert.equal(manual.status, 201);
    await impressoes.encerrar(a.db, id, 'concluida', 'x');
    const [p] = await lista(a);
    assert.deepEqual([p.filamentos[0].previstoG, p.filamentos[0].sugeridoG, p.registrados], [85, 35, [{ filamentoId: rolo, gramas: 50 }]]);
    const velho = await registrar(a, id, [item(rolo, 85, [0], 0)]);
    assert.equal(velho.status, 409);
    assert.match(velho.dados.erro, /já há 50 g registrados/);
    assert.equal((await registrar(a, id, [item(rolo, 35, [0], 50)])).status, 201);
    assert.equal(a.saldo(rolo), 915);
  });

  test('o consumo de uma impressão não reduz a sugestão da outra', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const primeira = await pendente(a, [filamento(0, 40, 1)]);
    const segunda = await pendente(a, [filamento(0, 60, 1)]);
    // Registrada tarde, depois do início da segunda.
    assert.equal((await registrar(a, primeira, [item(rolo, 40, [0])])).status, 201);
    const [p] = await lista(a);
    assert.deepEqual([p.id, p.filamentos[0].sugeridoG, p.registrados], [segunda, 60, []]);
    assert.equal((await registrar(a, segunda, [item(rolo, 60, [0])])).status, 201);
    assert.equal(a.saldo(rolo), 900);
  });

  test('dois filamentos no mesmo rolo viram um item; repetir o rolo ou o filamento é recusado', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const [x, y] = [a.rolo(1000, 1), a.rolo(1000, 2)];
    const id = await pendente(a, [filamento(0, 20, 1), filamento(1, 15, 1)]);
    assert.deepEqual((await lista(a))[0].filamentos.map((f: { filamentoId: number }) => f.filamentoId), [x, x]);
    assert.equal((await registrar(a, id, [item(x, 20, [0]), item(x, 15, [1])])).status, 400);
    assert.equal((await registrar(a, id, [item(x, 20, [0]), item(y, 15, [0])])).status, 400);
    assert.equal(a.saldo(x), 1000);
    assert.equal((await registrar(a, id, [item(x, 35, [0, 1])])).status, 201);
    assert.equal(a.saldo(x), 965);
  });

  test('o rolo sugerido é o que estava no espaço quando a impressão começou', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const antes = a.rolo(1000, 1);
    const id = await abrir(a, [filamento(0, 85, 1), filamento(1, 5, 2), filamento(2, 5, null)]);
    a.db.exec('DELETE FROM rolo_impressora');
    a.rolo(1000, 1);
    const noOutro = a.rolo(1000, 2);
    await impressoes.encerrar(a.db, id, 'concluida', 'x');
    const [p] = await lista(a);
    // Espaço vazio no começo: vale o que está lá agora. Sem espaço: a pessoa escolhe.
    assert.deepEqual(p.filamentos.map((f: { filamentoId: number }) => f.filamentoId), [antes, noOutro, null]);
    // O rolo não precisa mais estar na impressora.
    assert.equal((await registrar(a, id, [item(antes, 85, [0])])).status, 201);
  });

  test('impressora sem AMS usa o único rolo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    a.db.exec('UPDATE impressora SET ams = 0');
    const rolo = a.rolo(1000, 1);
    await pendente(a, [filamento(0, 85, null, { externo: true })]);
    assert.equal((await lista(a))[0].filamentos[0].filamentoId, rolo);
  });

  test('interrompida ou incerta: a sugestão é proporcional ao progresso', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    a.rolo(1000, 1);
    await pendente(a, [filamento(0, 80, 1), filamento(1, 1, 2)], 'interrompida', 37);
    await pendente(a, [filamento(0, 80, 1)], 'incerto', 50);
    await pendente(a, [filamento(0, 80, 1)], 'interrompida', 0);
    const sugestoes = (await lista(a)).map((p: { filamentos: { previstoG: number; sugeridoG: number }[] }) => p.filamentos.map((f) => [f.previstoG, f.sugeridoG]));
    assert.deepEqual(sugestoes, [[[80, 30], [1, 1]], [[80, 40]], [[80, 0]]]);
  });

  test('entradas inválidas são recusadas sem mexer em nada', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await pendente(a, [filamento(0, 85, 1)]);
    const certo = item(rolo, 85, [0]);
    const ruins: object[][] = [
      [], [{ ...certo, gramas: 0 }], [{ ...certo, gramas: -5 }], [{ ...certo, gramas: 1.5 }], [{ ...certo, gramas: 1_000_001 }], [{ ...certo, gramas: '85' }],
      [{ ...certo, registradoG: undefined }], [{ ...certo, registradoG: -1 }], [{ ...certo, indices: [64] }], [{ ...certo, indices: [-1] }],
      Array.from({ length: 17 }, (_, i) => item(i + 1, 1, [])),
    ];
    for (const rolos of ruins) assert.equal((await registrar(a, id, rolos)).status, 400, JSON.stringify(rolos));
    assert.equal((await registrar(a, 999, [certo])).status, 404);
    assert.equal((await registrar(a, id, [item(999, 1, [0])])).status, 404);
    assert.equal(a.saldo(rolo), 1000);
    // Ainda em andamento: não é pendência.
    const andando = await abrir(a, [filamento(0, 85, 1)]);
    assert.equal((await registrar(a, andando, [certo])).status, 409);
    assert.equal((await a.chamar(PESSOA, 'POST', `/api/impressoes/${andando}/descarte`)).status, 409);
  });
});

describe('desfazer e descartar', () => {
  test('desfazer devolve o saldo e a pendência, que pode ser registrada de novo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await pendente(a, [filamento(0, 85, 1)]);
    for (let i = 0; i < 2; i++) {
      const { dados } = await registrar(a, id, [item(rolo, 85, [0])]);
      assert.equal((await a.chamar(PESSOA, 'POST', '/api/movimentacoes/estornos', { ids: dados.ids })).status, 201);
      assert.equal(a.saldo(rolo), 1000);
      assert.equal((await estornar(a, dados.ids[0])).status, 409, 'estorno repetido');
      const [p] = await lista(a);
      assert.deepEqual([p.id, p.reaberta, p.filamentos[0].sugeridoG, p.registrados], [id, true, 85, []]);
    }
  });

  test('estorno parcial: volta só o que foi desfeito', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const [x, y] = [a.rolo(1000, 1), a.rolo(1000, 2)];
    const id = await pendente(a, [filamento(0, 40, 1), filamento(1, 60, 2)]);
    const { ids } = (await registrar(a, id, [item(x, 40, [0]), item(y, 60, [1])])).dados;
    assert.equal((await estornar(a, ids[1])).status, 201);
    const [p] = await lista(a);
    assert.deepEqual(p.filamentos.map((f: { indice: number; sugeridoG: number }) => [f.indice, f.sugeridoG]), [[1, 60]]);
    assert.deepEqual(p.gravados, [{ filamentoId: x, gramas: 40 }]);
    assert.equal((await registrar(a, id, [item(y, 55, [1])])).status, 201);
    assert.deepEqual([a.saldo(x), a.saldo(y), (await lista(a)).length], [960, 945, 0]);
  });

  test('estorno parcial e descarte: o que ficou gravado continua valendo', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const [x, y] = [a.rolo(1000, 1), a.rolo(1000, 2)];
    const id = await pendente(a, [filamento(0, 40, 1), filamento(1, 60, 2)]);
    const { ids } = (await registrar(a, id, [item(x, 40, [0]), item(y, 60, [1])])).dados;
    await estornar(a, ids[1]);
    assert.equal((await a.chamar(PESSOA, 'POST', `/api/impressoes/${id}/descarte`)).status, 200);
    assert.deepEqual([a.saldo(x), a.saldo(y), (await lista(a)).length], [960, 1000, 0]);
    // Descartada não volta por estorno.
    await estornar(a, ids[0]);
    assert.equal((await lista(a)).length, 0);
  });

  test('descartar não mexe no estoque, vale uma vez e fica na auditoria', PRAZO, async (t) => {
    const a = await criarAmbiente(t);
    const rolo = a.rolo(1000, 1);
    const id = await pendente(a, [filamento(0, 85, 1)]);
    const r = await Promise.all([1, 2].map(() => a.chamar(PESSOA, 'POST', `/api/impressoes/${id}/descarte`)));
    assert.deepEqual(r.map((x) => x.status).sort(), [200, 409]);
    assert.equal(a.saldo(rolo), 1000);
    assert.equal((await registrar(a, id, [item(rolo, 85, [0])])).status, 409);
    const auditoria = (await a.chamar(ADMIN, 'GET', '/api/admin/auditoria')).dados;
    assert.deepEqual([auditoria[0].email, auditoria[0].acao, auditoria[0].detalhe], [PESSOA, 'Descartou consumo', 'Impressora 1: Peça']);
    assert.equal((await a.chamar(PESSOA, 'POST', '/api/impressoes/999/descarte')).status, 404);
  });
});

test('excluir impressora com pendência ou impressão aberta pede confirmação e mantém o histórico', PRAZO, async (t) => {
  const a = await criarAmbiente(t);
  const rolo = a.rolo(1000);
  const registrada = await pendente(a, [filamento(0, 85, null)]);
  assert.equal((await registrar(a, registrada, [item(rolo, 85, [0])])).status, 201);
  await abrir(a, []);
  const rota = '/api/admin/impressoras/1';
  for (const situacao of ['andamento', 'pendente']) {
    if (situacao === 'pendente') a.db.exec("UPDATE impressao SET situacao = 'pendente', resultado = 'incerto' WHERE situacao = 'andamento'");
    const r = await a.chamar(ADMIN, 'DELETE', rota);
    assert.deepEqual([r.status, r.dados.codigo], [409, 'pendencia'], situacao);
  }
  assert.equal((await a.chamar(ADMIN, 'DELETE', `${rota}?confirmar=sim`)).status, 400);
  assert.equal((await a.chamar(ADMIN, 'DELETE', `${rota}?confirmar=pendencia`)).status, 200);
  assert.deepEqual([a.linhas().length, a.saldo(rolo)], [0, 915]);
  assert.equal((await a.chamar(PESSOA, 'GET', '/api/impressoras/1/ao-vivo')).status, 404);
  assert.deepEqual(await lista(a), []);
});
