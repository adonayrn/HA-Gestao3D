/** Lê os vértices de um STL binário ou em texto: 9 números por triângulo. */
export function lerTriangulos(arquivo: ArrayBuffer): Float32Array {
  const dados = new DataView(arquivo);
  const total = arquivo.byteLength >= 84 ? dados.getUint32(80, true) : 0;
  if (total > 0 && arquivo.byteLength === 84 + total * 50) {
    const v = new Float32Array(total * 9);
    // Cada triângulo tem a normal (12 bytes), 3 vértices (36) e um atributo (2).
    for (let t = 0; t < total; t++) {
      for (let n = 0; n < 9; n++) v[t * 9 + n] = dados.getFloat32(84 + t * 50 + 12 + n * 4, true);
    }
    return v;
  }
  const numeros: number[] = [];
  for (const [, x, y, z] of new TextDecoder().decode(arquivo).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/gi)) {
    numeros.push(Number(x), Number(y), Number(z));
  }
  return new Float32Array(numeros.slice(0, numeros.length - (numeros.length % 9)));
}

const GIRO = (35 * Math.PI) / 180;
const ALTURA = (28 * Math.PI) / 180;
const LUZ = [-0.37, 0.56, 0.74] as const;
const COR = [125, 175, 240] as const;

/** Desenha a peça vista de cima e de lado, em RGBA com fundo transparente. Sem volume visível, não devolve nada. */
export function desenharStl(vertices: Float32Array, largura: number, altura: number): Uint8ClampedArray<ArrayBuffer> | undefined {
  // Posição na tela (direita e para cima) e proximidade de quem olha.
  const p = new Float32Array(vertices.length);
  let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < vertices.length; i += 3) {
    const [x, y, z] = [vertices[i]!, vertices[i + 1]!, vertices[i + 2]!];
    const fundo = x * Math.sin(GIRO) + y * Math.cos(GIRO);
    p[i] = x * Math.cos(GIRO) - y * Math.sin(GIRO);
    p[i + 1] = z * Math.cos(ALTURA) + fundo * Math.sin(ALTURA);
    p[i + 2] = z * Math.sin(ALTURA) - fundo * Math.cos(ALTURA);
    minX = Math.min(minX, p[i]!);
    maxX = Math.max(maxX, p[i]!);
    minY = Math.min(minY, p[i + 1]!);
    maxY = Math.max(maxY, p[i + 1]!);
  }
  const escala = Math.min(largura / (maxX - minX), altura / (maxY - minY)) * 0.9;
  if (!Number.isFinite(escala) || escala <= 0) return undefined;
  const [meioX, meioY] = [(minX + maxX) / 2, (minY + maxY) / 2];

  const imagem = new Uint8ClampedArray(largura * altura * 4);
  const perto = new Float32Array(largura * altura).fill(-Infinity);
  for (let i = 0; i < p.length; i += 9) {
    const ax = (p[i]! - meioX) * escala + largura / 2;
    const ay = altura / 2 - (p[i + 1]! - meioY) * escala;
    const bx = (p[i + 3]! - meioX) * escala + largura / 2;
    const by = altura / 2 - (p[i + 4]! - meioY) * escala;
    const cx = (p[i + 6]! - meioX) * escala + largura / 2;
    const cy = altura / 2 - (p[i + 7]! - meioY) * escala;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!area) continue;
    const luz = iluminar(p, i);
    const x1 = Math.min(largura - 1, Math.floor(Math.max(ax, bx, cx)));
    const y1 = Math.min(altura - 1, Math.floor(Math.max(ay, by, cy)));
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= y1; y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= x1; x++) {
        // Quanto o centro do ponto está perto de cada vértice. Negativo: fora do triângulo.
        const b = ((x + 0.5 - ax) * (cy - ay) - (y + 0.5 - ay) * (cx - ax)) / area;
        const c = ((bx - ax) * (y + 0.5 - ay) - (by - ay) * (x + 0.5 - ax)) / area;
        if (b < 0 || c < 0 || b + c > 1) continue;
        const z = p[i + 2]! * (1 - b - c) + p[i + 5]! * b + p[i + 8]! * c;
        const n = y * largura + x;
        if (z <= perto[n]!) continue;
        perto[n] = z;
        for (let k = 0; k < 3; k++) imagem[n * 4 + k] = COR[k]! * luz;
        imagem[n * 4 + 3] = 255;
      }
    }
  }
  return imagem;
}

/** Claridade da face, de 0,3 a 1, conforme o ângulo com a luz. */
function iluminar(p: Float32Array, i: number) {
  const [ux, uy, uz] = [p[i + 3]! - p[i]!, p[i + 4]! - p[i + 1]!, p[i + 5]! - p[i + 2]!];
  const [vx, vy, vz] = [p[i + 6]! - p[i]!, p[i + 7]! - p[i + 1]!, p[i + 8]! - p[i + 2]!];
  const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  // A face visível aponta para quem olha, mesmo se o arquivo tiver os vértices em ordem invertida.
  const lado = (nz < 0 ? -1 : 1) / (Math.hypot(nx, ny, nz) || 1);
  const luz = Math.max(0, (nx * LUZ[0] + ny * LUZ[1] + nz * LUZ[2]) * lado);
  // Poucos tons deixam o PNG menor.
  return 0.3 + (0.7 * Math.round(luz * 40)) / 40;
}
