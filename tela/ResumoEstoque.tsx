import { useEffect, useState } from 'react';
import { abaixoDoMinimo } from '../compartilhado/calculo.ts';
import { type Filamento, gramasTexto, kg, nomeFilamento, numeroRolo, reais, valorRestante } from './api.ts';
import { Amostra } from './CamposCorMarca.tsx';
import { Carretel, SeloBaixo } from './Carretel.tsx';
import { memorizar, useMemoria, verHistorico } from './memoria.ts';
import { Dialogo } from './ui.tsx';

interface Props {
  filamentos: Filamento[];
  minimoG: number;
  /** Saldo menos o que a impressora já somou para o rolo montado. */
  restante: (f: Filamento) => number;
  /** Mostra o rolo no lugar dele, na Bancada. */
  aoMostrar: (f: Filamento) => void;
  aoAgir: (f: Filamento, acao: 'editar' | 'copiar' | 'ajuste') => void;
}

/** Totais do estoque, com as listas do que está acabando e do que acabou. */
export function ResumoEstoque({ filamentos, minimoG, restante, aoMostrar, aoAgir }: Props) {
  /** Rolo esgotado escolhido na busca do topo. */
  const [procurado] = useMemoria<number | undefined>('bancada-esgotado', undefined);
  const [lista, setLista] = useState<'baixo' | 'esgotados' | undefined>(procurado ? 'esgotados' : undefined);
  useEffect(() => memorizar('bancada-esgotado', undefined), []);

  const ativos = filamentos.filter((f) => f.saldoG > 0);
  const baixos = ativos.filter((f) => abaixoDoMinimo(restante(f), minimoG)).toSorted((a, b) => restante(a) - restante(b));
  const esgotados = filamentos.filter((f) => f.saldoG === 0).toSorted((a, b) => Number(b.id === procurado) - Number(a.id === procurado));

  /** Fecha a lista antes de abrir o que foi escolhido. */
  const escolher = (acao: () => void) => () => {
    setLista(undefined);
    acao();
  };
  const botao = (f: Filamento, nome: string, acao: () => void) => (
    <button type="button" onClick={escolher(acao)} aria-label={`${nome}: ${nomeFilamento(f)} ${numeroRolo(f.id)}`}>
      {nome}
    </button>
  );
  const linha = (f: Filamento) => (
    <li key={f.id} className={f.id === procurado ? 'achada' : undefined}>
      {f.saldoG > 0 && <Carretel filamento={f} restaG={restante(f)} minimoG={minimoG} />}
      <div className="descricao">
        <h3>
          {f.saldoG === 0 && <Amostra {...f} />}
          {nomeFilamento(f)} <span className="marca">{[numeroRolo(f.id), f.marca].filter(Boolean).join(' · ')}</span>
        </h3>
        <p>{f.saldoG > 0 ? `${gramasTexto(restante(f))} · ${f.localNome}` : `Comprado em ${f.loja}`}</p>
        {f.saldoG > 0 && <SeloBaixo restaG={restante(f)} minimoG={minimoG} />}
      </div>
      <div className="botoes">
        {f.saldoG > 0 ? (
          botao(f, 'Mostrar', () => aoMostrar(f))
        ) : (
          <>
            {botao(f, 'Copiar', () => aoAgir(f, 'copiar'))}
            {botao(f, 'Editar', () => aoAgir(f, 'editar'))}
            {botao(f, 'Ajustar saldo', () => aoAgir(f, 'ajuste'))}
            {botao(f, 'Ver histórico', () => verHistorico(f.id))}
          </>
        )}
      </div>
    </li>
  );
  const contagem = (quantos: number, abre: 'baixo' | 'esgotados', nome: string) =>
    quantos ? (
      <button type="button" className="numero" aria-haspopup="dialog" aria-label={`${nome}: ${quantos}. Ver quais`} onClick={() => setLista(abre)}>
        {quantos} <small>Ver quais</small>
      </button>
    ) : (
      0
    );

  return (
    <>
      <dl className="resumo">
        <div>
          <dt>Em estoque</dt>
          <dd>{kg(ativos.reduce((s, f) => s + f.saldoG, 0))}</dd>
        </div>
        <div>
          <dt>Valor em estoque</dt>
          <dd>{reais(valorRestante(ativos))}</dd>
        </div>
        <div>
          <dt>Rolos com saldo</dt>
          <dd>{ativos.length}</dd>
        </div>
        <div>
          <dt>Estoque baixo</dt>
          <dd>{contagem(baixos.length, 'baixo', 'Estoque baixo')}</dd>
        </div>
        <div>
          <dt>Esgotados</dt>
          <dd>{contagem(esgotados.length, 'esgotados', 'Esgotados')}</dd>
        </div>
      </dl>
      {lista && (
        <Dialogo titulo={lista === 'baixo' ? 'Estoque baixo' : 'Rolos esgotados'} cancelar="Fechar" aoFechar={() => setLista(undefined)}>
          {(lista === 'baixo' ? baixos : esgotados).length === 0 && <p className="vazio">Nenhum rolo nesta lista.</p>}
          <ul className="lista rolos-resumo">{(lista === 'baixo' ? baixos : esgotados).map(linha)}</ul>
        </Dialogo>
      )}
    </>
  );
}
