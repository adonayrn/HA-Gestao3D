import { useState } from 'react';

/** Filtros e rascunhos que sobrevivem à troca de página. Somem ao recarregar ou sair do sistema. */
const guardados = new Map<string, unknown>();

export const memorizar = (chave: string, valor: unknown) => void guardados.set(chave, valor);
export const esquecer = () => guardados.clear();

export type Periodo = '' | 'mes' | 'anterior' | 'dias' | 'ano';
export interface FiltrosHistorico {
  filamentoId?: number;
  tipo: string;
  periodo: Periodo;
}
export const FILTROS_HISTORICO: FiltrosHistorico = { tipo: '', periodo: '' };

export function verHistorico(filamentoId: number) {
  memorizar('historico', { ...FILTROS_HISTORICO, filamentoId });
  window.location.hash = '#/historico';
}

/** Como `useState`, mas a página reencontra o valor quando volta. */
export function useMemoria<T>(chave: string, inicial: T) {
  const [valor, setValor] = useState<T>(() => (guardados.has(chave) ? (guardados.get(chave) as T) : inicial));
  const mudar = (novo: T) => {
    memorizar(chave, novo);
    setValor(novo);
  };
  return [valor, mudar] as const;
}
