import { useState } from 'react';
import { type Filamento, type Impressora, type Local, locaisDeRolo, nomeFilamento, numeroRolo } from './api.ts';
import { vagasLivres } from './CamposLocal.tsx';
import { Menu } from './Menu.tsx';

interface Props {
  filamento: Filamento;
  filamentos: Filamento[];
  locais: Local[];
  impressoras: Impressora[];
  /** Ponto da tela em que o menu abre. */
  x: number;
  y: number;
  /** Recebe o mesmo destino usado ao arrastar, como `vaga:3:linha 1, coluna 2`. */
  aoEscolher: (alvo: string) => void;
  /** Sem ela, o menu abre direto em "Mover para". */
  aoEditar?: () => void;
  aoFechar: () => void;
}

interface Opcao {
  nome: string;
  nota?: string;
  /** Destino final. */
  alvo?: string;
  /** Espaços para escolher antes de mover. */
  espacos?: Opcao[];
}

const maiuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const livres = (n: number) => (n === 0 ? 'cheio' : n === 1 ? '1 livre' : `${n} livres`);

/** Menu do rolo: editar ou mover. Em "Mover para", primeiro a impressora ou o local, depois o espaço. */
export function MenuMover({ filamento: f, filamentos, locais, impressoras, x, y, aoEscolher, aoEditar, aoFechar }: Props) {
  const [movendo, setMovendo] = useState(!aoEditar);
  const [aberta, setAberta] = useState<Opcao>();
  const nome = `${nomeFilamento(f)} ${numeroRolo(f.id)}`;

  const daImpressora = (i: Impressora): Opcao => {
    const espacos = Array.from({ length: i.ams || 1 }, (_, n): Opcao => {
      const outro = i.rolos.find((r) => r.espaco === n + 1);
      return { nome: `Espaço ${n + 1}`, nota: outro && `trocar com ${numeroRolo(outro.filamentoId)}`, alvo: `espaco:${i.id}:${n + 1}` };
    }).filter((_, n) => !i.rolos.some((r) => r.espaco === n + 1 && r.filamentoId === f.id));
    if (!i.ams) return { nome: i.nome, nota: espacos[0]?.nota, alvo: `espaco:${i.id}:1` };
    return { nome: i.nome, nota: livres(i.ams - i.rolos.length), espacos };
  };
  const doLocal = (l: Local): Opcao => {
    if (!l.linhas) return { nome: l.caminho, alvo: `local:${l.id}` };
    const vagas = vagasLivres(l, filamentos);
    return { nome: l.caminho, nota: livres(vagas.length), espacos: vagas.map((v) => ({ nome: maiuscula(v), alvo: `vaga:${l.id}:${v}` })) };
  };
  // De uma impressora para outra, o rolo precisa sair antes. Com um espaço só, não há para onde ir na mesma impressora.
  const destinos = [
    ...impressoras.filter((i) => !f.impressoraId || (i.id === f.impressoraId && i.ams > 1)).map(daImpressora),
    ...locaisDeRolo(locais).map(doLocal),
  ];
  const opcoes = aberta?.espacos ?? destinos;

  if (!movendo) {
    return (
      <Menu key="acoes" titulo={nome} x={x} y={y} aoFechar={aoFechar}>
        <button type="button" role="menuitem" onClick={aoEditar}>
          Editar
        </button>
        <button type="button" role="menuitem" aria-haspopup="menu" onClick={() => setMovendo(true)}>
          <span>Mover para</span>
          <small>›</small>
        </button>
      </Menu>
    );
  }
  const voltar = aberta ? () => setAberta(undefined) : aoEditar && (() => setMovendo(false));
  return (
    <Menu key="mover" titulo={`Mover ${nome} para`} x={x} y={y} nivel={aberta?.nome} aoVoltar={voltar} aoFechar={aoFechar}>
      {opcoes.map((o, n) => (
        <button
          key={`${aberta?.nome ?? ''}-${n}`}
          type="button"
          role="menuitem"
          aria-haspopup={o.espacos ? 'menu' : undefined}
          disabled={o.espacos?.length === 0}
          onClick={() => (o.alvo ? aoEscolher(o.alvo) : setAberta(o))}
        >
          <span>{o.nome}</span>
          <small>
            {o.nota}
            {o.espacos && ' ›'}
          </small>
        </button>
      ))}
      {destinos.length === 0 && <p>Cadastre um local ou uma impressora primeiro.</p>}
    </Menu>
  );
}
