/** "PLA Silk Azul e Verde". O tipo comum não aparece. */
export const nomeFilamento = (f: { material: string; variacao: string; cor: string; cor2: string }) =>
  [f.material, f.variacao === 'Comum' ? '' : f.variacao, f.cor, f.cor2 && `e ${f.cor2}`].filter(Boolean).join(' ');

/** Número curto do rolo, para diferenciar rolos iguais e escrever no carretel. */
export const numeroRolo = (id: number) => `nº ${id}`;

export const GRADE_MAX = 20;
/** Zero linhas e colunas: local antigo, ainda sem grade. */
export interface Grade {
  linhas: number;
  colunas: number;
}
/** Texto gravado na posição do rolo e no histórico. */
export const nomeVaga = (linha: number, coluna: number) => `linha ${linha}, coluna ${coluna}`;

/** Lê "linha 1, coluna 2". Textos livres antigos, como "Fundo", não são espaço da grade. */
export function lerVaga(posicao: string) {
  const [, linha, coluna] = /^linha (\d{1,2}), coluna (\d{1,2})$/.exec(posicao) ?? [];
  return linha && coluna ? { linha: Number(linha), coluna: Number(coluna) } : undefined;
}

export function vagaExiste(grade: Grade, posicao: string) {
  const v = lerVaga(posicao);
  return v !== undefined && v.linha >= 1 && v.coluna >= 1 && v.linha <= grade.linhas && v.coluna <= grade.colunas;
}

/** Consumos à espera de confirmação em uma impressora. Com tantos, novas impressões não são acompanhadas. */
export const PENDENCIAS_MAX = 200;

/** Limite de filamentos em um AMS: quatro unidades de quatro. */
export const AMS_MAX = 16;
