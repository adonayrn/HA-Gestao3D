/** "#rrggbb" em três números. */
const canais = (cor: string) => /^#[0-9a-f]{6}$/i.test(cor) && [1, 3, 5].map((i) => parseInt(cor.slice(i, i + 2), 16));

/** Diferença entre duas cores, de 0 (iguais) a 441 (preto e branco). Nula se faltar uma delas. */
export function distanciaCor(a: string, b: string) {
  const [x, y] = [canais(a), canais(b)];
  return x && y ? Math.hypot(...x.map((v, i) => v - y[i]!)) : null;
}

const base = (material: string) => material.trim().toUpperCase().split(/\s+/)[0]!;
/** "PLA Basic" e "PLA" são o mesmo material. Vazio não é igual a nada. */
export const mesmoMaterial = (a: string, b: string) => base(a) !== '' && base(a) === base(b);
