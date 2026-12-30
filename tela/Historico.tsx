import { useEffect, useState } from 'react';
import { api, dataHora, type Filamento, kg, mensagem, type Movimentacao, nomeFilamento, numeroRolo, onde, type PaginaHistorico, useDados } from './api.ts';
import { CampoFilamento } from './CampoFilamento.tsx';
import { FILTROS_HISTORICO, type FiltrosHistorico, type Periodo, useMemoria } from './memoria.ts';
import { Movimentar } from './Movimentar.tsx';
import { Campo, Dialogo, Erro, Pagina } from './ui.tsx';

export const TIPOS: Record<Movimentacao['tipo'], string> = {
  compra: 'Compra',
  consumo: 'Consumo',
  transferencia: 'Transferência',
  ajuste: 'Ajuste',
  correcao: 'Correção de compra',
  estorno: 'Estorno',
};

export function trajeto(m: Movimentacao) {
  const destino = m.destino && onde(m.destino, m.destinoPosicao);
  return m.origem && destino ? `${onde(m.origem, m.origemPosicao)} → ${destino}` : destino;
}

const PERIODOS: Record<Periodo, string> = {
  '': 'Todo o período',
  mes: 'Este mês',
  anterior: 'Mês passado',
  dias: 'Últimos 30 dias',
  ano: 'Este ano',
};

/** Limites do período no fuso de quem usa. O fim fica de fora. */
function limites(periodo: Periodo): { de?: Date; ate?: Date } {
  const h = new Date();
  const [ano, mes] = [h.getFullYear(), h.getMonth()];
  if (periodo === 'mes') return { de: new Date(ano, mes, 1) };
  if (periodo === 'anterior') return { de: new Date(ano, mes - 1, 1), ate: new Date(ano, mes, 1) };
  if (periodo === 'dias') return { de: new Date(ano, mes, h.getDate() - 29) };
  if (periodo === 'ano') return { de: new Date(ano, 0, 1) };
  return {};
}

function consultaDe({ filamentoId, tipo, periodo }: FiltrosHistorico) {
  const { de, ate } = limites(periodo);
  const q = new URLSearchParams();
  if (filamentoId) q.set('filamentoId', String(filamentoId));
  if (tipo) q.set('tipo', tipo);
  if (de) q.set('de', de.toISOString());
  if (ate) q.set('ate', ate.toISOString());
  return q.toString();
}

export function Historico() {
  const { dados: filamentos = [], recarregar: recarregarFilamentos } = useDados<Filamento[]>('/filamentos');
  const [filtros, setFiltros] = useMemoria<FiltrosHistorico>('historico', FILTROS_HISTORICO);
  const mudar = (m: Partial<FiltrosHistorico>) => setFiltros({ ...filtros, ...m });
  const consulta = consultaDe(filtros);
  const [versao, setVersao] = useState(0);
  const [registrando, setRegistrando] = useState(false);

  // Desfazer pelo aviso também muda a lista, inclusive as páginas já carregadas.
  useEffect(() => {
    const mudou = () => setVersao((v) => v + 1);
    window.addEventListener('dados-mudaram', mudou);
    return () => window.removeEventListener('dados-mudaram', mudou);
  }, []);

  async function atualizar() {
    await recarregarFilamentos();
    setVersao((v) => v + 1);
  }

  return (
    <Pagina
      titulo="Histórico"
      acao={
        filamentos.length > 0 && (
          <button className="principal" onClick={() => setRegistrando(true)}>
            Registrar movimentação
          </button>
        )
      }
    >
      <div className="filtros">
        <CampoFilamento
          filamentos={filamentos}
          valor={filtros.filamentoId}
          vazio="Todos"
          aoMudar={(filamentoId) => mudar({ filamentoId })}
        />
        <Campo rotulo="Tipo">
          <select value={filtros.tipo} onChange={(e) => mudar({ tipo: e.target.value })}>
            <option value="">Todos</option>
            {Object.entries(TIPOS).map(([v, nome]) => (
              <option key={v} value={v}>
                {nome}
              </option>
            ))}
          </select>
        </Campo>
        <Campo rotulo="Período">
          <select value={filtros.periodo} onChange={(e) => mudar({ periodo: e.target.value as Periodo })}>
            {Object.entries(PERIODOS).map(([v, nome]) => (
              <option key={v} value={v}>
                {nome}
              </option>
            ))}
          </select>
        </Campo>
      </div>
      <Movimentacoes key={`${consulta}-${versao}`} consulta={consulta} aoMudar={atualizar} />
      {registrando && <Movimentar filamentos={filamentos} aoFechar={() => setRegistrando(false)} aoSalvar={atualizar} />}
    </Pagina>
  );
}

function Movimentacoes({ consulta, aoMudar }: { consulta: string; aoMudar: () => Promise<void> }) {
  const { dados, erro } = useDados<PaginaHistorico>(`/movimentacoes?${consulta}`);
  const [extras, setExtras] = useState<PaginaHistorico>();
  const [erroMais, setErroMais] = useState('');
  const [estornando, setEstornando] = useState<Movimentacao>();
  const itens = [...(dados?.itens ?? []), ...(extras?.itens ?? [])];
  const temMais = (extras ?? dados)?.temMais;

  async function carregarMais() {
    try {
      const proxima = await api<PaginaHistorico>('GET', `/movimentacoes?${consulta}&antesDe=${itens.at(-1)!.id}`);
      setExtras((e) => ({ ...proxima, itens: [...(e?.itens ?? []), ...proxima.itens] }));
      setErroMais('');
    } catch (e) {
      setErroMais(mensagem(e));
    }
  }

  return (
    <>
      <Erro>{erro}</Erro>
      {dados && (
        <p className="total-consumo">
          Consumo no período: <strong>{kg(dados.consumoG)}</strong>
        </p>
      )}
      {dados && itens.length === 0 && (
        <p className="vazio">
          {consulta ? 'Nenhuma movimentação com esses filtros.' : 'As compras, os consumos e as mudanças de local aparecem aqui.'}
        </p>
      )}
      <ul className="lista">
        {itens.map((m) => (
          <li key={m.id} className={m.estornada ? 'estornada' : undefined}>
            <div className="descricao">
              <h2>
                {TIPOS[m.tipo]}: {nomeFilamento(m)} <span className="marca">{numeroRolo(m.filamentoId)}</span>
              </h2>
              <p>{[trajeto(m), m.detalhe].filter(Boolean).join(' · ')}</p>
              <p>
                {dataHora(m.criadoEm)}, por {m.usuario}
              </p>
            </div>
            {m.deltaG !== 0 && (
              <div className="saldo">
                <strong>
                  {m.deltaG > 0 ? '+' : '−'}
                  {kg(Math.abs(m.deltaG))}
                </strong>
              </div>
            )}
            <div className="botoes">
              {m.estornada ? (
                <span>Estornada</span>
              ) : (
                m.tipo !== 'estorno' &&
                m.tipo !== 'correcao' && (
                  <button onClick={() => setEstornando(m)} aria-label={`Estornar ${TIPOS[m.tipo]} de ${nomeFilamento(m)}`}>
                    Estornar
                  </button>
                )
              )}
            </div>
          </li>
        ))}
      </ul>
      <Erro>{erroMais}</Erro>
      {temMais && <button onClick={() => void carregarMais()}>Carregar mais</button>}
      {estornando && (
        <Dialogo
          titulo={`Estornar ${TIPOS[estornando.tipo].toLocaleLowerCase('pt-BR')}?`}
          botao="Estornar"
          perigo
          aoFechar={() => setEstornando(undefined)}
          aoEnviar={async () => {
            await api('POST', `/movimentacoes/${estornando.id}/estorno`);
            await aoMudar();
          }}
        >
          <p>O efeito é desfeito e as duas movimentações continuam no histórico. Um estorno não pode ser desfeito.</p>
        </Dialogo>
      )}
    </>
  );
}
