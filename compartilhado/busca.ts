/** Sem acentos nem maiúsculas. "nº" vira "no", para achar também quem digita assim. */
const simples = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();

/** Diz se o texto tem todas as palavras do termo, em qualquer ordem. Sem termo, nada é encontrado. */
export function criarBusca(termo: string) {
  const palavras = simples(termo).split(/\s+/).filter(Boolean);
  return (...textos: (string | null)[]) => {
    const texto = simples(textos.filter(Boolean).join(' '));
    return palavras.length > 0 && palavras.every((p) => texto.includes(p));
  };
}
