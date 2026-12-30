import { api, type Filamento, type Lancado, type Local, nomeFilamento, numeroRolo, onde } from './api.ts';
import { avisar } from './avisos.tsx';

/** Registra a transferência e mostra o aviso com Desfazer. */
export async function moverRolo(f: Filamento, destino: Local, posicao: string) {
  const { id } = await api<Lancado>('POST', '/movimentacoes', {
    tipo: 'transferencia',
    filamentoId: f.id,
    destinoId: destino.id,
    posicao,
    detalhe: '',
  });
  avisar(`${nomeFilamento(f)} ${numeroRolo(f.id)} está em ${onde(destino.caminho, posicao)}.`, id);
}
