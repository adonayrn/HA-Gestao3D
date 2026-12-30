import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { mensagem } from './api.ts';

const TRACOS = {
  bancada: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.500 13v7M13 16.500h7',
  filamentos: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 6a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
  locais: 'M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.800 7 11 7 11Zm0-13.500a2.500 2.500 0 1 0 0 5 2.500 2.500 0 0 0 0-5Z',
  impressoras: 'M4 4h16v16H4zM4 8.500h16M10 8.500v3l2 2 2-2v-3M8 17h8',
  pecas: 'M12 3l8 4.500v9L12 21l-8-4.500v-9zM4 7.500l8 4.500 8-4.500M12 12v9',
  pasta: 'M3.500 6h6l2 2.500h9V19h-17z',
  buscar: 'M10.500 4a6.500 6.500 0 1 0 0 13 6.500 6.500 0 0 0 0-13ZM15.500 15.500 20 20',
  fechar: 'M6 6l12 12M18 6 6 18',
  mais: 'M4 12a1.500 1.500 0 1 0 3 0 1.500 1.500 0 1 0-3 0M10.500 12a1.500 1.500 0 1 0 3 0 1.500 1.500 0 1 0-3 0M17 12a1.500 1.500 0 1 0 3 0 1.500 1.500 0 1 0-3 0',
  historico: 'M3.500 12a8.500 8.500 0 1 0 2.600-6.100L3.500 8.500M3.500 4v4.500H8M12 7.500V12l3 2',
  calculadora: 'M6 3h12v18H6zM9 7h6M9 11.500h.01M12 11.500h.01M15 11.500h.01M9 15h.01M12 15h.01M15 15v2.500M9 18h3',
  administracao: 'M12 3l7.500 3v5.500c0 4.500-3.100 8-7.500 9.500-4.400-1.500-7.500-5-7.500-9.500V6zM9 12l2.200 2.200L15 10',
  sair: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h9',
} as const;
export type NomeIcone = keyof typeof TRACOS;

export function Icone({ nome }: { nome: NomeIcone }) {
  return (
    <svg className="icone" viewBox="0 0 24 24" aria-hidden="true">
      <path d={TRACOS[nome]} />
    </svg>
  );
}

export function Campo({ rotulo, dica, children }: { rotulo: string; dica?: string; children: ReactNode }) {
  return (
    <label className="campo">
      <span>{rotulo}</span>
      {children}
      {dica && <small>{dica}</small>}
    </label>
  );
}

export function Erro({ children }: { children?: ReactNode }) {
  return children ? (
    <p className="erro" role="alert">
      {children}
    </p>
  ) : null;
}

export function Pagina({ titulo, acao, children }: { titulo: string; acao?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <header className="cabecalho">
        <h1>{titulo}</h1>
        {acao}
      </header>
      {children}
    </section>
  );
}

interface PropsDialogo {
  titulo: string;
  /** Texto do botão principal. Sem `aoEnviar`, a janela só mostra algo e não tem esse botão. */
  botao?: string;
  perigo?: boolean;
  /** Texto do botão que fecha a janela. */
  cancelar?: string;
  /** Desliga o botão principal. */
  desligado?: boolean;
  /** Há algo preenchido que o formulário não percebe: pergunta antes de fechar. */
  pendente?: boolean;
  aoEnviar?: (dados: FormData) => Promise<unknown>;
  aoFechar: () => void;
  children: ReactNode;
}

/** Janela com formulário: mostra o erro sem perder o que foi digitado e fecha quando dá certo. */
export function Dialogo({ titulo, botao, perigo, cancelar = 'Cancelar', desligado, pendente, aoEnviar, aoFechar, children }: PropsDialogo) {
  const ref = useRef<HTMLDialogElement>(null);
  const idTitulo = useId();
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [mudou, setAlterado] = useState(false);
  const alterado = mudou || Boolean(pendente);
  const [descartando, setDescartando] = useState(false);

  /** Só pergunta quando há algo preenchido para perder. */
  function tentarFechar() {
    if (enviando) return;
    if (descartando) setDescartando(false);
    else if (alterado) setDescartando(true);
    else aoFechar();
  }
  useEffect(() => {
    const janela = ref.current;
    const antes = document.activeElement;
    janela?.showModal();
    return () => {
      janela?.close();
      // Pelo teclado, a pessoa continua de onde abriu a janela.
      if (antes instanceof HTMLElement) antes.focus({ preventScroll: true });
    };
  }, []);

  async function enviar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (enviando) return;
    const dados = new FormData(e.currentTarget);
    setErro('');
    setEnviando(true);
    try {
      await aoEnviar?.(dados);
      aoFechar();
    } catch (falha) {
      setErro(mensagem(falha));
      setEnviando(false);
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={idTitulo}
      onCancel={(e) => {
        // Fechar a lista de arquivos ou de opções também gera "cancel": só o da janela interessa.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        tentarFechar();
      }}
      onClose={(e) => {
        // O navegador pode fechar à força no segundo "voltar": reabre para não perder o que foi digitado.
        if (e.target !== e.currentTarget || e.currentTarget.open) return;
        if (!alterado && !enviando) return aoFechar();
        e.currentTarget.showModal();
        if (!enviando) setDescartando(true);
      }}
    >
      <form
        onSubmit={enviar}
        onChange={() => setAlterado(true)}
        onClick={(e) => {
          // A paleta de cores muda o formulário sem gerar "change".
          if ((e.target as Element).closest('.paleta button')) setAlterado(true);
        }}
      >
        <h2 id={idTitulo}>{titulo}</h2>
        {children}
        <Erro>{erro}</Erro>
        {descartando ? (
          <div className="descarte" role="alert">
            <p>Descartar o que você preencheu?</p>
            <div className="acoes">
              <button type="button" autoFocus onClick={() => setDescartando(false)}>
                Continuar preenchendo
              </button>
              <button type="button" className="perigo" onClick={aoFechar}>
                Descartar
              </button>
            </div>
          </div>
        ) : (
          <div className="acoes">
            <button type="button" onClick={tentarFechar}>
              {cancelar}
            </button>
            {aoEnviar && (
              <button className={perigo ? 'perigo' : 'principal'} disabled={desligado}>
                {enviando ? 'Salvando…' : botao}
              </button>
            )}
          </div>
        )}
      </form>
    </dialog>
  );
}

export const texto = (d: FormData, campo: string) => String(d.get(campo) ?? '').trim();
export const numero = (d: FormData, campo: string) => Number(d.get(campo));
/** Converte quilos digitados em gramas inteiros. */
export const gramas = (d: FormData, campo: string) => Math.round(numero(d, campo) * 1000);
