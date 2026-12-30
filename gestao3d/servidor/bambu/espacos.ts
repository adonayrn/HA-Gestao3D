import { distanciaCor, mesmoMaterial } from '../../compartilhado/cor.ts';
import { GRAMAS_MAX } from './fatiamento.ts';
import type { FilamentoPrevisto, Leitura, Peso } from './tipos.ts';

/** Cor até aqui é considerada a mesma. */
const PERTO = 60;
/** O segundo espaço precisa estar mais longe que o primeiro ao menos isto. Senão, há dúvida. */
const FOLGA = 30;

/** O estoque usa gramas inteiros. Um uso pequeno não vira zero. */
export const arredondar = (g: number) => (g > 0 && g < 1 ? 1 : Math.round(g));

function acharPelaCor(p: Peso, l: Leitura) {
  const [primeiro, segundo] = l.ams
    .filter((e) => mesmoMaterial(e.material, p.material))
    .flatMap((e) => {
      const distancia = distanciaCor(e.corHex, p.corHex);
      return distancia === null ? [] : [{ espaco: e.espaco, distancia }];
    })
    .sort((a, b) => a.distancia - b.distancia);
  if (!primeiro || primeiro.distancia > PERTO) return null;
  return !segundo || segundo.distancia - primeiro.distancia >= FOLGA ? primeiro.espaco : null;
}

/** Descobre o espaço de cada filamento. Em dúvida, fica sem espaço, e a pessoa escolhe o rolo. */
export function distribuir(pesos: Peso[], l: Leitura): FilamentoPrevisto[] {
  const previstos = pesos
    .map((p): FilamentoPrevisto => {
      const base = { indice: p.indice, material: p.material, corHex: p.corHex, gramas: arredondar(Math.min(p.gramas, GRAMAS_MAX)) };
      const posicao = p.posicaoAms ?? l.mapa?.[p.indice] ?? -1;
      if (posicao >= 254) return { ...base, espaco: null, externo: true, achadoPelaCor: false };
      if (posicao >= 0 && posicao < 16) return { ...base, espaco: posicao + 1, externo: false, achadoPelaCor: false };
      const espaco = acharPelaCor(p, l);
      return { ...base, espaco, externo: false, achadoPelaCor: espaco !== null };
    })
    .filter((f) => f.gramas > 0);
  // Espaço achado pela cor que outro filamento também usa: não dá para saber de quem é.
  return previstos.map((f) =>
    f.achadoPelaCor && previstos.some((o) => o !== f && o.espaco === f.espaco) ? { ...f, espaco: null, achadoPelaCor: false } : f,
  );
}
