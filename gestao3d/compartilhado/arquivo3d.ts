import { lerTriangulos } from './stl.ts';

/** Formatos aceitos no acervo: malhas, projetos de CAD e arquivos prontos para imprimir. */
const FORMATOS = new Set(
  ('stl 3mf obj step stp iges igs ply amf off wrl x3d 3ds fbx dae glb gltf blend scad fcstd f3d f3z ' +
    'skp 3dm ipt iam sldprt sldasm sat x_t x_b gcode bgcode').split(' '),
);
export const FORMATO_INVALIDO = 'Escolha um arquivo 3D, como STL, 3MF, OBJ ou STEP.';

export const extensaoDe = (nome: string) => /\.([a-z0-9_]+)$/i.exec(nome.trim())?.[1]?.toLowerCase() ?? '';
export const ehArquivo3d = (nome: string) => FORMATOS.has(extensaoDe(nome));
/** Só destes formatos sabemos tirar a miniatura. */
export const temMiniatura = (nome: string) => ['stl', '3mf', 'obj'].includes(extensaoDe(nome));

/** Limites contra arquivo pequeno que cresce demais ao ser aberto. */
const MAX_ABERTO = 300 * 1024 * 1024;
const GRANDE_DEMAIS = 'Arquivo grande demais ao ser aberto.';
const MAX_NUMEROS = 36_000_000;
const MAX_NIVEIS = 8;

/** Imagem que o fatiador ou o CAD já guardou dentro do 3MF. */
export async function imagemDe(nome: string, arquivo: ArrayBuffer) {
  if (extensaoDe(nome) !== '3mf') return undefined;
  const zip = abrirZip(arquivo);
  const nomes = [...zip.keys()];
  const achada = [/^metadata\/plate_1\.png$/i, /thumbnail[^/]*\.(png|jpe?g)$/i].map((r) => nomes.find((n) => r.test(n))).find(Boolean);
  return achada ? zip.get(achada)!() : undefined;
}

/** Vértices do modelo: 9 números por triângulo. */
export async function verticesDe(nome: string, arquivo: ArrayBuffer): Promise<Float32Array> {
  const tipo = extensaoDe(nome);
  if (tipo === 'stl') return lerTriangulos(arquivo);
  if (tipo === 'obj') return lerObj(new TextDecoder().decode(arquivo));
  if (tipo === '3mf') return ler3mf(arquivo);
  throw new Error('Formato sem miniatura.');
}

function lerObj(texto: string) {
  const pontos: number[] = [];
  const saida: number[] = [];
  for (const [, tipo, resto = ''] of texto.matchAll(/^[ \t]*(v|f)[ \t]+(.+)$/gm)) {
    const partes = resto.trim().split(/\s+/);
    if (tipo === 'v') {
      pontos.push(Number(partes[0]), Number(partes[1]), Number(partes[2]));
      continue;
    }
    // "3/1/2": só o primeiro número é o ponto. Negativo conta a partir do último.
    const face = partes.map((p) => {
      const n = parseInt(p, 10);
      return n < 0 ? pontos.length / 3 + n : n - 1;
    });
    // Face com mais de três lados vira um leque de triângulos.
    for (let i = 2; i < face.length; i++) {
      for (const p of [face[0]!, face[i - 1]!, face[i]!]) saida.push(pontos[p * 3]!, pontos[p * 3 + 1]!, pontos[p * 3 + 2]!);
    }
    if (saida.length > MAX_NUMEROS) throw new Error('Arquivo detalhado demais.');
  }
  return new Float32Array(saida);
}

// ---------- 3MF: um zip com o modelo em XML ----------

/** Guardadas porque são usadas uma vez por ponto do modelo. */
const buscas = new Map<string, RegExp>();
function atributo(texto: string, nome: string) {
  let busca = buscas.get(nome);
  if (!busca) buscas.set(nome, (busca = new RegExp(`\\b${nome}\\s*=\\s*["']([^"']*)["']`)));
  return busca.exec(texto)?.[1];
}
const semBarra = (caminho: string) => caminho.replace(/^\//, '');

type Matriz = number[];
const PARADA: Matriz = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
function lerMatriz(texto?: string): Matriz {
  const m = texto?.trim().split(/\s+/).map(Number);
  return m?.length === 12 ? m : PARADA;
}
/** Ponto em linha vezes matriz 4×3, como define o 3MF. */
const mover = (m: Matriz, x: number, y: number, z: number) =>
  [0, 1, 2].map((i) => x * m[i]! + y * m[i + 3]! + z * m[i + 6]! + m[i + 9]!) as [number, number, number];
/** Aplica `a` e depois `b`. */
function juntar(a: Matriz, b: Matriz): Matriz {
  const [ox, oy, oz] = [b[9]!, b[10]!, b[11]!];
  return [0, 3, 6, 9].flatMap((i) => {
    const [x, y, z] = mover(b, a[i]!, a[i + 1]!, a[i + 2]!);
    return i === 9 ? [x, y, z] : [x - ox, y - oy, z - oz];
  });
}

async function ler3mf(arquivo: ArrayBuffer) {
  const zip = abrirZip(arquivo);
  const principal = [...zip.keys()].find((n) => /^3d\/[^/]+\.model$/i.test(n));
  if (!principal) throw new Error('O 3MF não tem modelo.');

  const lidos = new Map<string, { xml: string; objetos: Map<string, string> }>();
  const abrir = async (caminho: string) => {
    let lido = lidos.get(caminho);
    if (!lido) {
      const xml = new TextDecoder().decode(await zip.get(caminho)?.());
      const objetos = new Map<string, string>();
      for (const [, cabecalho = '', corpo = ''] of xml.matchAll(/<object\b([^>]*)>([\s\S]*?)<\/object>/g)) {
        objetos.set(atributo(cabecalho, 'id') ?? '', corpo);
      }
      lido = { xml, objetos };
      lidos.set(caminho, lido);
    }
    return lido;
  };

  const saida: number[] = [];
  async function desenhar(caminho: string, id: string, m: Matriz, nivel: number) {
    const corpo = (await abrir(caminho)).objetos.get(id);
    if (corpo === undefined || nivel > MAX_NIVEIS) return;
    const pontos: number[] = [];
    for (const [v] of corpo.matchAll(/<vertex\b[^>]*>/g)) {
      pontos.push(...mover(m, Number(atributo(v, 'x')), Number(atributo(v, 'y')), Number(atributo(v, 'z'))));
    }
    for (const [t] of corpo.matchAll(/<triangle\b[^>]*>/g)) {
      for (const v of ['v1', 'v2', 'v3']) {
        const p = Number(atributo(t, v)) * 3;
        saida.push(pontos[p]!, pontos[p + 1]!, pontos[p + 2]!);
      }
    }
    if (saida.length > MAX_NUMEROS) throw new Error('Arquivo detalhado demais.');
    await desenharPartes(corpo, 'component', caminho, m, nivel + 1);
  }
  /** Um projeto pode repetir o mesmo objeto, em outra posição ou em outro arquivo do zip. */
  async function desenharPartes(xml: string, marca: 'item' | 'component', caminho: string, m: Matriz, nivel: number) {
    for (const [parte] of xml.matchAll(new RegExp(`<${marca}\\b[^>]*>`, 'g'))) {
      const outro = atributo(parte, 'path');
      const propria = lerMatriz(atributo(parte, 'transform'));
      await desenhar(outro ? semBarra(outro) : caminho, atributo(parte, 'objectid') ?? '', juntar(propria, m), nivel);
    }
  }
  await desenharPartes((await abrir(principal)).xml, 'item', principal, PARADA, 0);
  return new Float32Array(saida);
}

/** Lista os arquivos do zip. Cada um só é aberto quando pedido, até o limite de bytes informado. */
export function abrirZip(arquivo: ArrayBuffer) {
  const d = new DataView(arquivo);
  // O índice fica no fim, antes de um comentário de até 64 KB.
  let fim = arquivo.byteLength - 22;
  const limite = Math.max(0, fim - 65_535);
  while (fim >= limite && d.getUint32(fim, true) !== 0x06054b50) fim--;
  if (fim < limite) throw new Error('O arquivo não é um 3MF válido.');

  const itens = new Map<string, (limite?: number) => Promise<Uint8Array<ArrayBuffer>>>();
  let p = d.getUint32(fim + 16, true);
  for (let n = d.getUint16(fim + 10, true); n > 0 && d.getUint32(p, true) === 0x02014b50; n--) {
    const [metodo, tamanho, inicio] = [d.getUint16(p + 10, true), d.getUint32(p + 20, true), d.getUint32(p + 42, true)];
    const letras = d.getUint16(p + 28, true);
    const nome = new TextDecoder().decode(new Uint8Array(arquivo, p + 46, letras));
    itens.set(semBarra(nome), async (limite = MAX_ABERTO) => {
      const dados = inicio + 30 + d.getUint16(inicio + 26, true) + d.getUint16(inicio + 28, true);
      return abrirItem(new Uint8Array(arquivo, dados, tamanho), metodo, limite);
    });
    p += 46 + letras + d.getUint16(p + 30, true) + d.getUint16(p + 32, true);
  }
  return itens;
}

async function abrirItem(dados: Uint8Array<ArrayBuffer>, metodo: number, limite: number) {
  if (metodo === 0) {
    if (dados.length > limite) throw new Error(GRANDE_DEMAIS);
    return dados;
  }
  if (metodo !== 8) throw new Error('Compactação desconhecida.');
  const leitor = new Blob([dados]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const partes: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (let r = await leitor.read(); !r.done; r = await leitor.read()) {
    total += r.value.length;
    if (total > limite) {
      await leitor.cancel();
      throw new Error(GRANDE_DEMAIS);
    }
    partes.push(r.value);
  }
  return new Uint8Array(await new Blob(partes).arrayBuffer());
}
