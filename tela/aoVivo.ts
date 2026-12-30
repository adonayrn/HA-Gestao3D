import { useEffect, useState } from 'react';
import { api, type AoVivo, type Impressora, type Pendencia } from './api.ts';

const INTERVALO_MS = 10_000;

interface Leituras {
  /** Leitura de cada impressora, pelo código dela. */
  aoVivo: Record<number, AoVivo>;
  pendentes: Pendencia[];
}

/**
 * Impressões ao vivo e consumos pendentes, buscados a cada 10 segundos com a página visível.
 * Fica separado das outras listas para não mexer no que está sendo digitado.
 */
export function useAoVivo(ids: number[]) {
  const [leituras, setLeituras] = useState<Leituras>({ aoVivo: {}, pendentes: [] });
  const lista = ids.join(',');
  useEffect(() => {
    if (!lista) return;
    let ativo = true;
    let buscando = false;
    let desatualizado = false;

    async function buscar() {
      if (buscando || document.visibilityState !== 'visible') return;
      buscando = true;
      desatualizado = false;
      // Na falha, vale o último dado: a hora da leitura aparece na tela.
      const semErro = <T>(rota: string) => api<T>('GET', rota).catch(() => undefined);
      const [pendentes, ...lidas] = await Promise.all([
        semErro<Pendencia[]>('/impressoes/pendentes'),
        ...lista.split(',').map(async (id) => [id, await semErro<AoVivo>(`/impressoras/${id}/ao-vivo`)] as const),
      ]);
      buscando = false;
      if (!ativo) return;
      // Algo foi gravado durante a busca: a resposta pode ser de antes.
      if (desatualizado) return void buscar();
      setLeituras((antes) => ({
        aoVivo: { ...antes.aoVivo, ...Object.fromEntries(lidas.filter(([, v]) => v)) },
        pendentes: pendentes ?? antes.pendentes,
      }));
    }
    const mudou = () => {
      desatualizado = true;
      void buscar();
    };
    const repetir = () => void buscar();

    repetir();
    const relogio = setInterval(repetir, INTERVALO_MS);
    document.addEventListener('visibilitychange', repetir);
    window.addEventListener('dados-mudaram', mudou);
    return () => {
      ativo = false;
      clearInterval(relogio);
      document.removeEventListener('visibilitychange', repetir);
      window.removeEventListener('dados-mudaram', mudou);
    };
  }, [lista]);
  return leituras;
}

// ---------- Uso somado dos rolos ----------

/** Uso que as impressões somaram para um rolo que está na impressora. A baixa é na retirada. */
export const usosDoRolo = (pendentes: Pendencia[], impressoraId: number, filamentoId: number) =>
  pendentes.flatMap((p) => {
    const dele = p.impressoraId === impressoraId ? p.filamentos.filter((f) => f.filamentoId === filamentoId) : [];
    const gramas = dele.reduce((s, f) => s + f.sugeridoG, 0);
    return gramas > 0 ? [{ id: p.id, nome: p.nome, gramas, estimado: p.resultado !== 'concluida' || p.progressoInicial > 0 }] : [];
  });
export const somaDosUsos = (usos: { gramas: number }[]) => usos.reduce((s, u) => s + u.gramas, 0);

/** Sem os gramas ou com um filamento que não é de nenhum rolo montado, a soma não resolve: a pessoa confere. */
export function precisaConferir(p: Pendencia, impressora: Impressora) {
  const montado = (f: Pendencia['filamentos'][number]) => impressora.rolos.some((r) => r.filamentoId === f.filamentoId);
  return !p.filamentos.some(montado) || p.filamentos.some((f) => f.sugeridoG > 0 && !montado(f));
}
