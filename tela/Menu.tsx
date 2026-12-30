import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react';

interface Props {
  titulo: string;
  /** Ponto da tela em que o menu abre. Ele se ajusta para caber. */
  x: number;
  y: number;
  /** Nome da lista aberta dentro do menu. Ao mudar, o foco vai para a primeira opção. */
  nivel?: string;
  aoVoltar?: () => void;
  aoFechar: () => void;
  children: ReactNode;
}

/** Menu do botão direito. As opções são botões com `role="menuitem"`. */
export function Menu({ titulo, x, y, nivel, aoVoltar, aoFechar, children }: Props) {
  const menu = useRef<HTMLDivElement>(null);

  /** Mantém o menu dentro da tela. */
  const posicionar = useEffectEvent(() => {
    const e = menu.current;
    if (!e) return;
    e.style.left = `${Math.max(8, Math.min(x, document.documentElement.clientWidth - e.offsetWidth - 8))}px`;
    e.style.top = `${Math.max(8, Math.min(y, window.innerHeight - e.offsetHeight - 8))}px`;
  });
  useLayoutEffect(() => {
    posicionar();
    (menu.current?.querySelector<HTMLElement>('button:enabled') ?? menu.current)?.focus({ preventScroll: true });
  }, [nivel]);

  const fechar = useEffectEvent(() => aoFechar());
  useEffect(() => {
    const controle = new AbortController();
    const { signal } = controle;
    const fora = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) fechar();
    };
    window.addEventListener('pointerdown', fora, { signal });
    window.addEventListener('wheel', fora, { signal, passive: true });
    // No celular, a barra de endereço muda a altura da tela: o menu acompanha.
    window.addEventListener('resize', () => posicionar(), { signal });
    return () => controle.abort();
  }, []);

  function teclou(e: KeyboardEvent) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      return aoFechar();
    }
    if (e.key === 'ArrowLeft') return aoVoltar?.();
    const botoes = [...menu.current!.querySelectorAll<HTMLElement>('button:enabled')];
    const atual = botoes.indexOf(document.activeElement as HTMLElement);
    const proximo = { ArrowDown: atual + 1, ArrowUp: atual - 1, Home: 0, End: -1 }[e.key];
    if (proximo === undefined) return;
    e.preventDefault();
    botoes.at(proximo % botoes.length)?.focus();
  }

  return (
    <div ref={menu} className="menu" role="menu" tabIndex={-1} aria-label={nivel ? `${titulo} ${nivel}` : titulo} onKeyDown={teclou}>
      <p>{nivel ?? titulo}</p>
      {aoVoltar && (
        <button type="button" role="menuitem" onClick={aoVoltar}>
          ‹ Voltar
        </button>
      )}
      {children}
    </div>
  );
}
