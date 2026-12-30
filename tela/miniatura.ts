import { imagemDe, verticesDe } from '../compartilhado/arquivo3d.ts';
import { desenharStl } from '../compartilhado/stl.ts';
import { api } from './api.ts';

/** Limite do servidor para a imagem em base64. */
const MAX_BASE64 = 60_000;

/** Guarda a imagem do arquivo na peça: a que vem dentro do 3MF ou um desenho do modelo. Falha se não houver o que mostrar. */
export async function criarMiniatura(pecaId: number, nome: string, arquivo: ArrayBuffer) {
  const pronta = await abrirImagem(nome, arquivo).catch(() => undefined);
  const vertices = pronta ? undefined : await verticesDe(nome, arquivo);
  // Peça muito detalhada gera imagem maior: nesse caso, diminui.
  for (const largura of [280, 200, 120]) {
    const altura = (largura * 3) / 4;
    const png = vertices ? desenhar(vertices, largura, altura) : reduzir(pronta!, largura, altura);
    if (png.length <= MAX_BASE64) return api('PUT', `/pecas/${pecaId}/miniatura`, { png, stlBytes: arquivo.byteLength });
  }
  throw new Error('Não foi possível criar a miniatura.');
}

async function abrirImagem(nome: string, arquivo: ArrayBuffer) {
  const dados = await imagemDe(nome, arquivo);
  return dados && createImageBitmap(new Blob([dados]));
}

/** Cabe no espaço da miniatura, sem distorcer. */
function reduzir(imagem: ImageBitmap, largura: number, altura: number) {
  const escala = Math.min(1, largura / imagem.width, altura / imagem.height);
  const [l, a] = [imagem.width, imagem.height].map((n) => Math.max(1, Math.round(n * escala))) as [number, number];
  const final = quadro(l, a);
  final.imageSmoothingQuality = 'high';
  final.drawImage(imagem, 0, 0, l, a);
  return final.canvas.toDataURL('image/png').split(',')[1]!;
}

function desenhar(vertices: Float32Array, largura: number, altura: number) {
  // O desenho é feito no dobro do tamanho e reduzido, para suavizar as bordas.
  const pontos = desenharStl(vertices, largura * 2, altura * 2);
  if (!pontos) throw new Error('O arquivo não tem volume para mostrar.');
  const [grande, final] = [quadro(largura * 2, altura * 2), quadro(largura, altura)];
  grande.putImageData(new ImageData(pontos, largura * 2, altura * 2), 0, 0);
  final.imageSmoothingQuality = 'high';
  final.drawImage(grande.canvas, 0, 0, largura, altura);
  return final.canvas.toDataURL('image/png').split(',')[1]!;
}

function quadro(largura: number, altura: number) {
  const canvas = document.createElement('canvas');
  canvas.width = largura;
  canvas.height = altura;
  return canvas.getContext('2d')!;
}
