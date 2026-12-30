import { useEffect, useState } from 'react';
import { api, mensagem } from './api.ts';

interface Aviso {
  texto: string;
  /** Movimentações que o botão Desfazer estorna. */
  movimentacoes: number[];
  /** Quando desfazer é mais do que estornar. */
  aoDesfazer?: () => Promise<unknown>;
}

/** Mostra no rodapé o que acabou de ser gravado. Sem texto, limpa o aviso. */
export const avisar = (texto = '', movimentacoes: number | number[] = [], aoDesfazer?: () => Promise<unknown>) =>
  window.dispatchEvent(new CustomEvent<Aviso>('aviso', { detail: { texto, movimentacoes: [movimentacoes].flat(), aoDesfazer } }));

const VAZIO: Aviso = { texto: '', movimentacoes: [] };

export function Avisos() {
  const [aviso, setAviso] = useState<Aviso>(VAZIO);
  const [desfazendo, setDesfazendo] = useState(false);
  useEffect(() => {
    const chegou = (e: Event) => setAviso((e as CustomEvent<Aviso>).detail);
    const limpar = () => setAviso(VAZIO);
    window.addEventListener('aviso', chegou);
    window.addEventListener('hashchange', limpar);
    return () => {
      window.removeEventListener('aviso', chegou);
      window.removeEventListener('hashchange', limpar);
    };
  }, []);

  async function desfazer() {
    if (desfazendo) return;
    setDesfazendo(true);
    try {
      await (aviso.aoDesfazer?.() ?? api('POST', '/movimentacoes/estornos', { ids: aviso.movimentacoes }));
      setAviso({ ...VAZIO, texto: aviso.aoDesfazer ? 'Desfeito.' : 'Desfeito. O estorno ficou no histórico.' });
    } catch (e) {
      setAviso({ ...VAZIO, texto: mensagem(e) });
    }
    window.dispatchEvent(new Event('dados-mudaram'));
    setDesfazendo(false);
  }

  return (
    <div className={aviso.texto ? 'rodape' : undefined}>
      <p role="status">{aviso.texto}</p>
      {aviso.texto && (
        <div className="botoes">
          {(aviso.movimentacoes.length > 0 || aviso.aoDesfazer) && (
            <button onClick={() => void desfazer()}>{desfazendo ? 'Desfazendo…' : 'Desfazer'}</button>
          )}
          <button onClick={() => setAviso(VAZIO)}>Fechar</button>
        </div>
      )}
    </div>
  );
}
