/** O aviso é de cada carretel, mesmo que haja outro igual guardado. Mínimo zero desliga o aviso. */
export const abaixoDoMinimo = (restaG: number, minimoG: number) => restaG < minimoG;

/** De 0 a 100. O saldo ajustado pode passar da quantidade comprada. */
export const porcentagemRestante = (restaG: number, quantidadeG: number) =>
  quantidadeG > 0 ? Math.min(100, Math.max(0, (restaG / quantidadeG) * 100)) : 0;

/** Separa o tempo do cálculo em horas e minutos: 2,5 vira 2 e 30. */
export function horasEMinutos(horas: number) {
  const total = Math.round(horas * 6000) / 100;
  const h = Math.floor(total / 60);
  return { h, min: Math.round((total - h * 60) * 100) / 100 };
}

/** Peso total e preço médio por kg de uma impressão com vários filamentos. */
export function juntarFilamentos(itens: { gramas: number; precoKg: number }[]) {
  const pesoG = itens.reduce((s, i) => s + i.gramas, 0);
  const precoKg = pesoG ? itens.reduce((s, i) => s + i.gramas * i.precoKg, 0) / pesoG : (itens[0]?.precoKg ?? 0);
  return { pesoG, precoKg };
}

export interface EntradaCalculo {
  precoKg: number;
  pesoG: number;
  horas: number;
  potenciaW: number;
  tarifaKwh: number;
  desgasteHora: number;
  maoDeObra: number;
  perdasPct: number;
  lucroPct: number;
}

/** Valores em reais. As perdas incidem sobre material, energia e desgaste. */
export function calcularCusto(e: EntradaCalculo) {
  const material = (e.pesoG / 1000) * e.precoKg;
  const energia = (e.potenciaW / 1000) * e.horas * e.tarifaKwh;
  const desgaste = e.desgasteHora * e.horas;
  const perdas = (material + energia + desgaste) * (e.perdasPct / 100);
  const total = material + energia + desgaste + perdas + e.maoDeObra;
  return { material, energia, desgaste, perdas, maoDeObra: e.maoDeObra, total, venda: total * (1 + e.lucroPct / 100) };
}
