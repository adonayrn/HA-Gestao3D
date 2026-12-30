import { type FocusEvent, type KeyboardEvent, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { criarBusca } from '../compartilhado/busca.ts';
import { type Filamento, gramasTexto, type Impressora, type Local, nomeFilamento, numeroRolo, type Peca, TIPOS_LOCAL, useDados, usePastas } from './api.ts';
import { memorizar } from './memoria.ts';
import { Erro, Icone, type NomeIcone } from './ui.tsx';

/** Resultados mostrados de cada tipo. */
const MAXIMO = 5;

interface Achado {
  chave: string;
  icone: NomeIcone;
  nome: string;
  detalhe: string;
  /** Prepara a página de destino e devolve o endereço dela. */
  preparar: () => string;
}

interface Props {
  /** Abre a página mesmo que ela já esteja na tela. */
  aoIr: (rota: string) => void;
}

/** Busca do topo. No celular, uma lupa abre o campo na largura toda. */
export function Busca({ aoIr }: Props) {
  const [aberta, setAberta] = useState(false);
  const [termo, setTermo] = useState('');
  const caixa = useRef<HTMLDivElement>(null);
  const campo = useRef<HTMLInputElement>(null);
  const lupa = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!aberta) return;
    const fora = (e: PointerEvent) => {
      if (!caixa.current?.contains(e.target as Node)) setAberta(false);
    };
    window.addEventListener('pointerdown', fora);
    return () => window.removeEventListener('pointerdown', fora);
  }, [aberta]);


  function fechar() {
    flushSync(() => setAberta(false));
    // No computador a lupa não aparece e o foco sai do campo.
    campo.current?.blur();
    lupa.current?.focus();
  }

  function teclou(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      return fechar();
    }
    const botoes = [...caixa.current!.querySelectorAll<HTMLElement>('.achados button')];
    if (e.key === 'Enter' && e.target === campo.current) {
      e.preventDefault();
      return botoes[0]?.click();
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const proximo = botoes.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1);
    if (proximo < 0) campo.current?.focus();
    else botoes[proximo]?.focus();
  }

  return (
    <div
      ref={caixa}
      className={`busca${aberta ? ' aberta' : ''}`}
      role="search"
      onKeyDown={teclou}
      onBlur={(e: FocusEvent) => {
        if (e.relatedTarget && !caixa.current?.contains(e.relatedTarget)) setAberta(false);
      }}
    >
      <button
        ref={lupa}
        type="button"
        className="discreto lupa"
        aria-label="Buscar"
        onClick={() => {
          // O celular só abre o teclado se o foco mudar no próprio toque.
          flushSync(() => setAberta(true));
          campo.current?.focus();
        }}
      >
        <Icone nome="buscar" />
      </button>
      <input
        ref={campo}
        type="search"
        value={termo}
        aria-label="Buscar filamento, local, peça ou impressora"
        placeholder="Buscar filamento, local, peça…"
        autoComplete="off"
        maxLength={80}
        onFocus={() => setAberta(true)}
        onChange={(e) => {
          setTermo(e.target.value);
          setAberta(true);
        }}
      />
      <button type="button" className="discreto fechar-busca" aria-label="Fechar a busca" onClick={fechar}>
        <Icone nome="fechar" />
      </button>
      {aberta && termo.trim() && (
        <Achados
          termo={termo}
          aoEscolher={(a) => {
            setAberta(false);
            setTermo('');
            aoIr(a.preparar());
          }}
        />
      )}
    </div>
  );
}

/** Existe só enquanto a lista está aberta: assim, cada busca usa dados atuais. */
function Achados({ termo, aoEscolher }: { termo: string; aoEscolher: (a: Achado) => void }) {
  const filamentos = useDados<Filamento[]>('/filamentos');
  const locais = useDados<Local[]>('/locais');
  const pecas = useDados<Peca[]>('/pecas');
  const pastas = usePastas();
  const impressoras = useDados<Impressora[]>('/impressoras');
  const fontes = [filamentos, locais, pecas, pastas, impressoras];
  const erro = fontes.find((f) => f.erro)?.erro;
  const carregando = !erro && fontes.some((f) => !f.dados);

  const acha = criarBusca(termo);
  const rolos = (quantos: number) => (quantos === 1 ? '1 rolo' : `${quantos} rolos`);
  const comSaldo = (filamentos.dados ?? []).filter((f) => f.saldoG > 0);
  const nomePasta = (p: Peca) => pastas.dados?.pastas.find((x) => x.id === p.pastaId)?.nome;

  const grupos: [string, Achado[]][] = [
    [
      'Filamentos',
      (filamentos.dados ?? [])
        .filter((f) => acha(nomeFilamento(f), numeroRolo(f.id), f.marca, f.loja, f.localNome))
        .toSorted((a, b) => Number(a.saldoG === 0) - Number(b.saldoG === 0))
        .map((f) => ({
          chave: `filamento-${f.id}`,
          icone: 'filamentos',
          nome: `${nomeFilamento(f)} ${numeroRolo(f.id)}`,
          detalhe: f.saldoG > 0 ? `${f.localNome} · ${gramasTexto(f.saldoG)}` : 'Esgotado',
          preparar: () => {
            // O rolo esgotado não ocupa lugar: aparece na lista de esgotados.
            if (f.saldoG === 0) {
              memorizar('bancada-esgotado', f.id);
              return 'bancada';
            }
            if (f.localId) memorizar('bancada-aberto', f.armarioId ?? f.localId);
            memorizar('bancada-rolo', f.id);
            return 'bancada';
          },
        })),
    ],
    [
      'Locais',
      (locais.dados ?? [])
        .filter((l) => acha(l.caminho))
        .map((l) => ({
          chave: `local-${l.id}`,
          icone: 'locais',
          nome: l.caminho,
          detalhe: `${TIPOS_LOCAL[l.tipo]} · ${rolos(comSaldo.filter((f) => f.localId === l.id || f.armarioId === l.id).length)}`,
          preparar: () => {
            // A prateleira ou gaveta aparece dentro do armário dela.
            memorizar('bancada-aberto', l.armarioId ?? l.id);
            memorizar('bancada-foco', true);
            return 'bancada';
          },
        })),
    ],
    [
      'Acervo STL',
      [
        ...(pastas.dados?.pastas ?? [])
          .filter((p) => acha(p.nome))
          .map(
            (p): Achado => ({
              chave: `pasta-${p.id}`,
              icone: 'pasta',
              nome: p.nome,
              detalhe: p.total === 1 ? '1 peça' : `${p.total} peças`,
              preparar: () => `pecas/${p.id}`,
            }),
          ),
        ...(pecas.dados ?? [])
          .filter((p) => acha(p.nome, nomePasta(p) ?? null))
          .map(
            (p): Achado => ({
              chave: `peca-${p.id}`,
              icone: 'pecas',
              nome: p.nome,
              detalhe: nomePasta(p) ?? 'Sem pasta',
              preparar: () => {
                memorizar('acervo-foco', p.id);
                return 'pecas';
              },
            }),
          ),
      ],
    ],
    [
      'Impressoras',
      (impressoras.dados ?? [])
        .filter((i) => acha(i.nome, i.modelo))
        .map((i) => ({
          chave: `impressora-${i.id}`,
          icone: 'impressoras',
          nome: i.nome,
          detalhe: i.modelo,
          preparar: () => 'impressoras',
        })),
    ],
  ];
  const comResultado = grupos.filter(([, itens]) => itens.length > 0);

  return (
    <div className="achados">
      <Erro>{erro}</Erro>
      <p role="status">{carregando ? 'Buscando…' : !erro && comResultado.length === 0 && 'Nada encontrado.'}</p>
      {!carregando &&
        comResultado.map(([titulo, itens]) => (
          <section key={titulo} aria-label={titulo}>
            <h2>{titulo}</h2>
            {itens.slice(0, MAXIMO).map((a) => (
              <button key={a.chave} type="button" onClick={() => aoEscolher(a)}>
                <Icone nome={a.icone} />
                <span>{a.nome}</span>
                <small>{a.detalhe}</small>
              </button>
            ))}
            {itens.length > MAXIMO && <p>E mais {itens.length - MAXIMO}. Digite mais para encontrar.</p>}
          </section>
        ))}
    </div>
  );
}
