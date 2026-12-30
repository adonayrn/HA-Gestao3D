import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from 'react';

/** Tempo que o dedo segura o item antes de arrastar. Antes disso, mover o dedo rola a página. */
const SEGURAR_MS = 280;

interface Gesto {
  item: string;
  x: number;
  y: number;
  toque: boolean;
  ativo: boolean;
  espera?: ReturnType<typeof setTimeout>;
}

interface Props {
  aceita: (item: string, alvo: string) => boolean;
  aoSoltar: (item: string, alvo: string) => void;
  /** Soltou em um lugar que não aceita o item. */
  aoRecusar?: (item: string, elemento: Element | null) => void;
}

/**
 * Arrastar com mouse ou dedo, ou escolher o item e depois o destino com clique ou teclado.
 * Itens são marcados com `data-item` e destinos com as propriedades de `alvo()`.
 */
export function useArraste({ aceita, aoSoltar, aoRecusar }: Props) {
  /** Item escolhido, arrastado ou não. */
  const [mao, setMao] = useState<string>();
  const [sobre, setSobre] = useState<string>();
  const [arrastando, setArrastando] = useState(false);
  const fantasma = useRef<HTMLDivElement>(null);
  const gesto = useRef<Gesto>(undefined);
  // O navegador ainda envia um clique depois de soltar: ele não conta como escolha.
  const ignorarClique = useRef(false);

  function largar() {
    setMao(undefined);
    setSobre(undefined);
    setArrastando(false);
  }
  function soltarEm(item: string, destino: string) {
    largar();
    aoSoltar(item, destino);
  }
  function alvoEm(item: string, elemento: Element | null) {
    // Um destino pode ficar dentro de outro: vale o mais próximo que aceita o item.
    for (let e = elemento?.closest<HTMLElement>('[data-alvo]'); e; e = e.parentElement?.closest<HTMLElement>('[data-alvo]')) {
      if (aceita(item, e.dataset.alvo!)) return e.dataset.alvo;
    }
    return undefined;
  }
  function posicionar(g: Gesto) {
    if (fantasma.current) fantasma.current.style.translate = `${g.x}px ${g.y}px`;
    setSobre(alvoEm(g.item, document.elementFromPoint(g.x, g.y)));
  }

  const comecar = useEffectEvent(() => {
    const g = gesto.current;
    if (!g) return;
    g.ativo = true;
    ignorarClique.current = true;
    setMao(g.item);
    setArrastando(true);
  });
  const desceu = useEffectEvent((e: PointerEvent) => {
    ignorarClique.current = false;
    const item = (e.target as Element).closest<HTMLElement>('[data-item]')?.dataset.item;
    if (!item || e.button !== 0 || !e.isPrimary) return;
    const toque = e.pointerType !== 'mouse';
    gesto.current = { item, x: e.clientX, y: e.clientY, toque, ativo: false, espera: toque ? setTimeout(() => comecar(), SEGURAR_MS) : undefined };
  });
  const moveu = useEffectEvent((e: PointerEvent) => {
    const g = gesto.current;
    if (!g || !e.isPrimary) return;
    if (!g.ativo) {
      const distancia = Math.hypot(e.clientX - g.x, e.clientY - g.y);
      if (g.toque) {
        if (distancia > 8) cancelarGesto();
        return;
      }
      if (distancia < 6) return;
      comecar();
    }
    g.x = e.clientX;
    g.y = e.clientY;
    posicionar(g);
  });
  function cancelarGesto() {
    clearTimeout(gesto.current?.espera);
    gesto.current = undefined;
  }
  const subiu = useEffectEvent((e: PointerEvent) => {
    const g = gesto.current;
    if (!g || !e.isPrimary) return;
    cancelarGesto();
    if (!g.ativo) return;
    const elemento = document.elementFromPoint(e.clientX, e.clientY);
    const destino = alvoEm(g.item, elemento);
    if (destino) return soltarEm(g.item, destino);
    largar();
    aoRecusar?.(g.item, elemento);
  });
  const interrompeu = useEffectEvent(() => {
    const ativo = gesto.current?.ativo;
    cancelarGesto();
    if (ativo) largar();
  });
  const clicou = useEffectEvent((e: MouseEvent) => {
    // Clique do teclado tem detail 0 e sempre vale.
    if (ignorarClique.current && e.detail > 0) {
      ignorarClique.current = false;
      return;
    }
    const elemento = e.target as Element;
    // Botões e campos comuns dentro de um destino continuam com a função deles.
    const controle = elemento.closest('button, a, input, select, label, dialog');
    if (controle && !controle.matches('[data-item], [data-alvo]')) return;
    const destino = mao && alvoEm(mao, elemento);
    if (mao && destino) return soltarEm(mao, destino);
    const item = elemento.closest<HTMLElement>('[data-item]')?.dataset.item;
    if (item) setMao(item === mao ? undefined : item);
  });
  const teclou = useEffectEvent((e: KeyboardEvent) => {
    if (!mao) return;
    if (e.key === 'Escape') {
      cancelarGesto();
      return largar();
    }
    const elemento = e.target as HTMLElement;
    if ((e.key === 'Enter' || e.key === ' ') && elemento.matches('div[data-alvo], section[data-alvo]')) {
      e.preventDefault();
      const destino = alvoEm(mao, elemento);
      if (destino) soltarEm(mao, destino);
    }
  });
  const semRolar = useEffectEvent((e: Event) => {
    if (gesto.current?.ativo) e.preventDefault();
  });
  const semMenu = useEffectEvent((e: Event) => {
    if (gesto.current?.toque) e.preventDefault();
  });

  useEffect(() => {
    const controle = new AbortController();
    const { signal } = controle;
    window.addEventListener('pointerdown', (e) => desceu(e), { signal });
    window.addEventListener('pointermove', (e) => moveu(e), { signal });
    window.addEventListener('pointerup', (e) => subiu(e), { signal });
    window.addEventListener('pointercancel', () => interrompeu(), { signal });
    window.addEventListener('click', (e) => clicou(e), { signal });
    window.addEventListener('keydown', (e) => teclou(e), { signal });
    window.addEventListener('contextmenu', (e) => semMenu(e), { signal });
    document.addEventListener('touchmove', (e) => semRolar(e), { signal, passive: false });
    return () => {
      controle.abort();
      clearTimeout(gesto.current?.espera);
    };
  }, []);

  /** Perto das bordas, a página ou a grade do local rola sozinha. */
  const rolar = useEffectEvent(() => {
    const g = gesto.current;
    if (!g?.ativo) return;
    const fim = document.querySelector('.dock')?.getBoundingClientRect().top ?? window.innerHeight;
    const vertical = g.y < 70 ? -10 : g.y > fim - 60 && g.y < fim ? 10 : 0;
    if (vertical) window.scrollBy(0, vertical);
    const grade = document.elementFromPoint(g.x, g.y)?.closest('.espacos');
    if (grade) {
      const { left, right } = grade.getBoundingClientRect();
      if (g.x < left + 30) grade.scrollLeft -= 8;
      else if (g.x > right - 30) grade.scrollLeft += 8;
    }
    posicionar(g);
  });
  useEffect(() => {
    if (!arrastando) return;
    let quadro = requestAnimationFrame(function repetir() {
      rolar();
      quadro = requestAnimationFrame(repetir);
    });
    return () => cancelAnimationFrame(quadro);
  }, [arrastando]);

  /** Propriedades de um destino. Só fica marcado quando aceita o item escolhido. */
  const alvo = (id: string, nome?: string, classe = '') => {
    const pode = mao !== undefined && aceita(mao, id);
    return {
      'data-alvo': id,
      className: `${classe}${pode ? ' pode' : ''}${pode && sobre === id ? ' sobre' : ''}`,
      ...(pode && nome ? { role: 'button', tabIndex: 0, 'aria-label': `Soltar em ${nome}` } : {}),
    };
  };
  const item = (id: string) => ({ 'data-item': id, 'aria-pressed': mao === id });

  return {
    mao,
    /** Destino debaixo do ponteiro durante o arraste. */
    sobre,
    arrastando,
    pegar: setMao,
    largar,
    alvo,
    item,
    /** Cópia do item que acompanha o ponteiro. */
    fantasma: (conteudo: ReactNode) =>
      arrastando && (
        <div ref={fantasma} className="fantasma arrastado" aria-hidden="true">
          <div>{conteudo}</div>
        </div>
      ),
  };
}
