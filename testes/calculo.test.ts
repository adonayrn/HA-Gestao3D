import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import { ehArquivo3d, imagemDe, verticesDe } from '../compartilhado/arquivo3d.ts';
import { abaixoDoMinimo, calcularCusto, horasEMinutos, juntarFilamentos, porcentagemRestante } from '../compartilhado/calculo.ts';
import { desenharStl, lerTriangulos } from '../compartilhado/stl.ts';

const base = {
  precoKg: 100,
  pesoG: 80,
  horas: 5,
  potenciaW: 120,
  tarifaKwh: 0.95,
  desgasteHora: 0.5,
  maoDeObra: 5,
  perdasPct: 5,
  lucroPct: 50,
};
const perto = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test('soma material, energia, desgaste, perdas e mão de obra', () => {
  const r = calcularCusto(base);
  perto(r.material, 8);
  perto(r.energia, 0.57);
  perto(r.desgaste, 2.5);
  perto(r.perdas, 0.5535);
  perto(r.total, 16.6235);
  perto(r.venda, 24.93525);
});

test('tudo zerado custa zero', () => {
  const zero = Object.fromEntries(Object.keys(base).map((k) => [k, 0])) as typeof base;
  assert.equal(calcularCusto(zero).venda, 0);
});

test('carretel abaixo do mínimo é avisado; no limite exato, não', () => {
  assert.equal(abaixoDoMinimo(349, 350), true);
  assert.equal(abaixoDoMinimo(350, 350), false);
  assert.equal(abaixoDoMinimo(0, 0), false);
});

test('porcentagem do carretel fica entre 0 e 100', () => {
  assert.equal(porcentagemRestante(200, 1000), 20);
  assert.equal(porcentagemRestante(1200, 1000), 100);
  assert.equal(porcentagemRestante(-5, 1000), 0);
  assert.equal(porcentagemRestante(0, 0), 0);
});

test('tempo do cálculo vira horas e minutos sem chegar a 60 minutos', () => {
  assert.deepEqual(horasEMinutos(2.5), { h: 2, min: 30 });
  assert.deepEqual(horasEMinutos(1 + 20 / 60), { h: 1, min: 20 });
  assert.deepEqual(horasEMinutos(1.99999999), { h: 2, min: 0 });
  assert.deepEqual(horasEMinutos(0), { h: 0, min: 0 });
});

test('vários filamentos somam o peso e o preço de cada um', () => {
  const junto = juntarFilamentos([
    { gramas: 80, precoKg: 100 },
    { gramas: 20, precoKg: 150 },
  ]);
  assert.equal(junto.pesoG, 100);
  perto(calcularCusto({ ...base, ...junto }).material, 11);
  assert.deepEqual(juntarFilamentos([{ gramas: 0, precoKg: 90 }]), { pesoG: 0, precoKg: 90 });
});

/** Um quadrado deitado, de 10 mm, feito de dois triângulos. */
const PLACA = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 0, 0, 10, 10, 0, 0, 10, 0];

test('STL binário e em texto dão os mesmos triângulos', () => {
  const binario = new DataView(new ArrayBuffer(84 + 100));
  binario.setUint32(80, 2, true);
  PLACA.forEach((v, n) => binario.setFloat32(84 + Math.floor(n / 9) * 50 + 12 + (n % 9) * 4, v, true));
  const vertices = Array.from({ length: 6 }, (_, n) => `vertex ${PLACA.slice(n * 3, n * 3 + 3).join(' ')}`).join('\n');
  const texto = new TextEncoder().encode(`solid x\n${vertices}\nendsolid x`).buffer;
  assert.deepEqual([...lerTriangulos(binario.buffer)], PLACA);
  assert.deepEqual([...lerTriangulos(texto)], PLACA);
  assert.equal(lerTriangulos(new ArrayBuffer(10)).length, 0);
});

test('miniatura do STL mostra a peça no centro e o fundo transparente', () => {
  const imagem = desenharStl(new Float32Array(PLACA), 80, 60)!;
  const opaco = (x: number, y: number) => imagem[(y * 80 + x) * 4 + 3];
  assert.deepEqual([opaco(40, 30), opaco(0, 0), opaco(79, 59)], [255, 0, 0]);
  assert.equal(desenharStl(new Float32Array(), 80, 60), undefined);
  assert.equal(desenharStl(new Float32Array([NaN, 0, 0, 1, 0, 0, 0, 1, 0]), 80, 60), undefined);
});

test('a face mais próxima cobre a de trás em qualquer ordem', () => {
  const alta = PLACA.map((v, n) => (n % 3 === 2 ? 5 : v));
  const parede = [0, 0, 0, 10, 0, 0, 10, 0, 5, 0, 0, 0, 10, 0, 5, 0, 0, 5];
  const a = desenharStl(new Float32Array([...PLACA, ...alta, ...parede]), 80, 60);
  const b = desenharStl(new Float32Array([...parede, ...alta, ...PLACA]), 80, 60);
  assert.deepEqual(a, b);
});

/** Zip mínimo, como o de um 3MF. */
function zip(arquivos: Record<string, string>) {
  const locais: Buffer[] = [];
  const indice: Buffer[] = [];
  let inicio = 0;
  for (const [nome, texto] of Object.entries(arquivos)) {
    const [n, dados] = [Buffer.from(nome), deflateRawSync(texto)];
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(n.length, 26);
    const item = Buffer.alloc(46);
    item.writeUInt32LE(0x02014b50, 0);
    item.writeUInt16LE(8, 10);
    item.writeUInt32LE(dados.length, 20);
    item.writeUInt16LE(n.length, 28);
    item.writeUInt32LE(inicio, 42);
    locais.push(local, n, dados);
    indice.push(item, n);
    inicio += 30 + n.length + dados.length;
  }
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(indice.length / 2, 10);
  fim.writeUInt32LE(inicio, 16);
  return new Uint8Array(Buffer.concat([...locais, ...indice, fim])).buffer;
}

test('reconhece arquivos 3D pela extensão', () => {
  for (const nome of ['a.STL', 'b.3mf', 'c.step', 'd e.obj', 'peça.x_t']) assert.ok(ehArquivo3d(nome), nome);
  for (const nome of ['a.html', 'b.exe', 'stl', 'c.stl.js', '']) assert.ok(!ehArquivo3d(nome), nome);
});

test('OBJ: face de quatro lados, índice negativo e textura', async () => {
  const obj = '# x\nv 0 0 0\nv 10 0 0\nv 10 10 0\nv 0 10 0\nvn 0 0 1\nf 1/1/1 2/2/1 3/3/1 -1/4/1\n';
  assert.deepEqual([...(await verticesDe('a.obj', new TextEncoder().encode(obj).buffer))], PLACA);
});

test('3MF: junta partes de outro arquivo na posição certa e acha a imagem', async () => {
  const malha =
    '<mesh><vertices><vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="0" y="1" z="0"/></vertices>' +
    '<triangles><triangle v1="0" v2="1" v3="2"/></triangles></mesh>';
  const arquivos = {
    '3D/3dmodel.model':
      '<model><resources><object id="2" type="model"><components>' +
      '<component p:path="/3D/Objects/o.model" objectid="1" transform="2 0 0 0 2 0 0 0 2 5 0 0"/></components></object></resources>' +
      '<build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 7"/><item objectid="99"/></build></model>',
    '3D/Objects/o.model': `<model><resources><object id="1" type="model">${malha}</object></resources></model>`,
  };
  assert.deepEqual([...(await verticesDe('a.3mf', zip(arquivos)))], [5, 0, 7, 7, 0, 7, 5, 2, 7]);
  assert.equal(await imagemDe('a.3mf', zip(arquivos)), undefined);
  const imagem = await imagemDe('a.3mf', zip({ ...arquivos, 'Metadata/plate_1.png': 'foto' }));
  assert.equal(new TextDecoder().decode(imagem), 'foto');
  // Objeto que contém a si mesmo não trava.
  const eterno = '<object id="1"><components><component objectid="1"/></components></object><build><item objectid="1"/></build>';
  assert.equal((await verticesDe('a.3mf', zip({ '3D/m.model': eterno }))).length, 0);
  await assert.rejects(verticesDe('a.3mf', new ArrayBuffer(100)));
  await assert.rejects(verticesDe('a.step', new ArrayBuffer(100)));
});
