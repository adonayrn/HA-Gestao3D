import { useState } from 'react';
import { calcularCusto, horasEMinutos, juntarFilamentos } from '../compartilhado/calculo.ts';
import {
  api,
  type Calculo,
  CAMPOS_IMPRESSORA,
  dataHora,
  type Filamento,
  type Impressora,
  gramasTexto,
  nomeFilamento,
  numeroRolo,
  reais,
  useDados,
  type ValoresImpressora,
} from './api.ts';
import { avisar } from './avisos.tsx';
import { CampoFilamento } from './CampoFilamento.tsx';
import { useMemoria } from './memoria.ts';
import { Campo, Dialogo, Erro, Pagina, texto } from './ui.tsx';

type Valores = Record<keyof ValoresImpressora, string>;
const comoTexto = (v: ValoresImpressora) => Object.fromEntries(CAMPOS_IMPRESSORA.map(([c]) => [c, String(v[c])])) as Valores;

/** Um filamento da impressão. */
interface Item {
  chave: number;
  filamentoId?: number;
  gramas: string;
  /** O cálculo aberto usa o preço do dia em que foi salvo, até trocar o filamento. */
  precoSalvo?: number;
}
const MAX_FILAMENTOS = 16;

/** O que está preenchido. Fica guardado enquanto o sistema estiver aberto. */
interface Rascunho {
  /** Vazio quando o cálculo aberto usou uma impressora já excluída. */
  impressoraId: number | '';
  impressora: string;
  itens: Item[];
  nome: string;
  horas: string;
  minutos: string;
  /** Só o que difere da impressora: o resto acompanha o cadastro dela. */
  valores: Partial<Valores>;
}

const novoRascunho = (i: Impressora): Rascunho => ({
  impressoraId: i.id,
  impressora: i.nome,
  itens: [{ chave: 1, gramas: '' }],
  nome: '',
  horas: '',
  minutos: '',
  valores: {},
});

function rascunhoDe(c: Calculo): Rascunho {
  const { h, min } = horasEMinutos(c.valores.horas);
  return {
    impressoraId: c.impressoraId ?? '',
    impressora: c.impressora,
    itens: c.filamentos.map((f, n) => ({ chave: n + 1, filamentoId: f.filamentoId, gramas: String(f.gramas), precoSalvo: f.precoKg })),
    nome: c.nome,
    horas: String(h),
    minutos: String(min),
    valores: comoTexto(c.valores),
  };
}

function duracao(horas: number) {
  const { h, min } = horasEMinutos(horas);
  return [h > 0 && `${h} h`, (min > 0 || h === 0) && `${min.toLocaleString('pt-BR')} min`].filter(Boolean).join(' ');
}

export function Calculadora() {
  const { dados: impressoras, erro: erroImpressoras } = useDados<Impressora[]>('/impressoras');
  const salvos = useDados<Calculo[]>('/calculos');
  const { dados: filamentos, erro, recarregar } = useDados<Filamento[]>('/filamentos');
  const [rascunho, setRascunho] = useMemoria<Rascunho | undefined>('calculo', undefined);
  const primeira = impressoras?.[0];
  return (
    <Pagina titulo="Calculadora de custo">
      <Erro>{erroImpressoras ?? erro}</Erro>
      {filamentos?.length === 0 && <p className="vazio">Cadastre um filamento para calcular com o preço real de compra.</p>}
      {impressoras?.length === 0 && (
        <p className="vazio">Falta cadastrar uma impressora no menu Impressoras para calcular com os valores dela.</p>
      )}
      {primeira && filamentos && filamentos.length > 0 && (
        <Formulario
          rascunho={rascunho ?? novoRascunho(primeira)}
          aoMudar={setRascunho}
          impressoras={impressoras}
          filamentos={filamentos}
          recarregar={recarregar}
          aoSalvar={salvos.recarregar}
        />
      )}
      <CalculosSalvos
        calculos={salvos.dados}
        erro={salvos.erro}
        recarregar={salvos.recarregar}
        podeAbrir={Boolean(impressoras?.length && filamentos?.length)}
        aoAbrir={(calculo) => {
          setRascunho(rascunhoDe(calculo));
          window.scrollTo({ top: 0 });
        }}
      />
    </Pagina>
  );
}

interface Props {
  rascunho: Rascunho;
  aoMudar: (r: Rascunho) => void;
  impressoras: Impressora[];
  filamentos: Filamento[];
  recarregar: () => Promise<void>;
  aoSalvar: () => Promise<void>;
}

const preenchido = (v = '') => v !== '' && Number(v) >= 0;

function Formulario({ rascunho: r, aoMudar, impressoras, filamentos, recarregar, aoSalvar }: Props) {
  const [registrando, setRegistrando] = useState(false);
  const [salvando, setSalvando] = useState(false);
  const mudar = (m: Partial<Rascunho>) => aoMudar({ ...r, ...m });

  const impressora = impressoras.find((i) => i.id === r.impressoraId);
  const valores: Partial<Valores> = { ...(impressora && comoTexto(impressora.valores)), ...r.valores };
  const itens = r.itens.map((item) => {
    const filamento = filamentos.find((f) => f.id === item.filamentoId);
    const precoKg = filamento && (item.precoSalvo ?? filamento.precoCentavos / 100 / (filamento.quantidadeG / 1000));
    return { ...item, filamento, precoKg };
  });
  /** Os que já têm filamento e gramas. */
  const prontos = itens.flatMap(({ filamento, precoKg, gramas, precoSalvo }) =>
    filamento && precoKg !== undefined && preenchido(gramas) ? [{ filamento, precoKg, gramas: Number(gramas), precoSalvo }] : [],
  );
  const mudarItem = (chave: number, m: Partial<Item>) =>
    mudar({ itens: r.itens.map((i) => (i.chave === chave ? { ...i, ...m } : i)) });
  const temTempo = (r.horas !== '' || r.minutos !== '') && Number(r.horas) >= 0 && Number(r.minutos) >= 0;
  const valoresCompletos = CAMPOS_IMPRESSORA.every(([c]) => preenchido(valores[c]));
  const entrada =
    prontos.length === itens.length && temTempo && valoresCompletos
      ? {
          ...(Object.fromEntries(CAMPOS_IMPRESSORA.map(([c]) => [c, Number(valores[c])])) as ValoresImpressora),
          ...juntarFilamentos(prontos),
          horas: Number(r.horas) + Number(r.minutos) / 60,
        }
      : undefined;
  const custo = entrada && calcularCusto(entrada);
  const consumos = prontos.map((p) => ({ filamento: p.filamento, gramas: Math.ceil(p.gramas) })).filter((c) => c.gramas > 0);
  const semSaldo = consumos.filter((c) => c.gramas > c.filamento.saldoG);
  const totalConsumo = gramasTexto(consumos.reduce((s, c) => s + c.gramas, 0));

  const campo = (rotulo: string, valor: string, aoDigitar: (v: string) => void) => (
    <Campo key={rotulo} rotulo={rotulo}>
      <input type="number" inputMode="decimal" min="0" step="any" value={valor} onChange={(e) => aoDigitar(e.target.value)} />
    </Campo>
  );

  return (
    <div className="calculadora">
      <div>
        {itens.map((item, n) => (
          <div key={item.chave} className="item-calculo">
            <CampoFilamento
              filamentos={filamentos}
              rotulo={itens.length > 1 ? `Filamento ${n + 1}` : 'Filamento'}
              valor={item.filamento?.id}
              usados={itens.flatMap((i) => (i !== item && i.filamentoId ? [i.filamentoId] : []))}
              obrigatorio
              aoMudar={(filamentoId) => mudarItem(item.chave, { filamentoId, precoSalvo: undefined })}
            />
            {campo('Gramas', item.gramas, (gramas) => mudarItem(item.chave, { gramas }))}
            {itens.length > 1 && (
              <button
                type="button"
                aria-label={`Tirar filamento ${n + 1}`}
                onClick={() => mudar({ itens: r.itens.filter((i) => i.chave !== item.chave) })}
              >
                Tirar
              </button>
            )}
          </div>
        ))}
        {itens.length < Math.min(MAX_FILAMENTOS, filamentos.length) && (
          <button
            type="button"
            onClick={() => mudar({ itens: [...r.itens, { chave: Math.max(...r.itens.map((i) => i.chave)) + 1, gramas: '' }] })}
          >
            Adicionar filamento
          </button>
        )}
        <div className="grade">
          <div className="par" role="group" aria-label="Tempo de impressão">
            {campo('Tempo: horas', r.horas, (horas) => mudar({ horas }))}
            {campo('Minutos', r.minutos, (minutos) => mudar({ minutos }))}
          </div>
          <Campo rotulo="Impressora">
            <select
              value={impressora?.id ?? ''}
              onChange={(e) => {
                const i = impressoras.find((x) => x.id === Number(e.target.value))!;
                mudar({ impressoraId: i.id, impressora: i.nome, valores: {} });
              }}
            >
              {!impressora && (
                <option value="" disabled>
                  {r.impressora} (excluída)
                </option>
              )}
              {impressoras.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.nome}
                </option>
              ))}
            </select>
          </Campo>
        </div>
        <details className="mais-detalhes">
          <summary>Ajustar valores: energia, desgaste, mão de obra, perdas e lucro</summary>
          <p className="nota">A mudança vale só para este cálculo.</p>
          <div className="grade">
            {CAMPOS_IMPRESSORA.map(([c, rotulo]) => campo(rotulo, valores[c] ?? '', (v) => mudar({ valores: { ...r.valores, [c]: v } })))}
          </div>
        </details>
      </div>
      <div className="resultado" aria-live="polite">
        {entrada && custo ? (
          <>
            <dl className="parcelas">
              {prontos.map(({ filamento: f, gramas, precoKg, precoSalvo }) => (
                <div key={f.id}>
                  <dt>
                    {nomeFilamento(f)} {numeroRolo(f.id)}
                    <small>
                      {gramasTexto(gramas)} a {reais(precoKg)} por kg{precoSalvo === undefined ? '' : ', preço salvo'}
                    </small>
                  </dt>
                  <dd>{reais((gramas / 1000) * precoKg)}</dd>
                </div>
              ))}
              {(
                [
                  [`Material, ${gramasTexto(entrada.pesoG)}`, custo.material],
                  ['Energia', custo.energia],
                  ['Desgaste da impressora', custo.desgaste],
                  ['Perdas e falhas', custo.perdas],
                  ['Mão de obra', custo.maoDeObra],
                ] as const
              ).map(([nome, v]) => (
                <div key={nome}>
                  <dt>{nome}</dt>
                  <dd>{reais(v)}</dd>
                </div>
              ))}
              <div className="total">
                <dt>Custo total</dt>
                <dd>{reais(custo.total)}</dd>
              </div>
              <div className="total">
                <dt>Venda sugerida</dt>
                <dd>{reais(custo.venda)}</dd>
              </div>
            </dl>
            {impressora ? (
              <button className="principal largo" onClick={() => setSalvando(true)}>
                Salvar cálculo
              </button>
            ) : (
              <p className="aviso">Escolha uma impressora para salvar este cálculo.</p>
            )}
            {semSaldo.map(({ filamento: f }) => (
              <p key={f.id} className="aviso">
                {nomeFilamento(f)} {numeroRolo(f.id)} tem só {gramasTexto(f.saldoG)}.
              </p>
            ))}
            {consumos.length > 0 && semSaldo.length === 0 && (
              <button className="largo" onClick={() => setRegistrando(true)}>
                Registrar consumo de {totalConsumo}
                {consumos.length > 1 && ` em ${consumos.length} rolos`}
              </button>
            )}
          </>
        ) : (
          <p>
            {prontos.length < itens.length
              ? 'Escolha cada filamento e informe os gramas e o tempo de impressão para ver o custo.'
              : valoresCompletos
                ? 'Informe o tempo de impressão, que aparece no fatiador, para ver o custo.'
                : 'Preencha todos os campos em Ajustar valores para ver o custo.'}
          </p>
        )}
      </div>
      {salvando && entrada && (
        <Dialogo
          titulo="Salvar cálculo"
          botao="Salvar"
          aoFechar={() => setSalvando(false)}
          aoEnviar={async (d) => {
            const nome = texto(d, 'nome');
            await api('POST', '/calculos', {
              nome,
              impressoraId: r.impressoraId,
              filamentos: prontos.map((p) => ({ filamentoId: p.filamento.id, gramas: p.gramas, precoKg: p.precoKg })),
              valores: entrada,
            });
            await aoSalvar();
            avisar(`Cálculo "${nome}" salvo.`);
          }}
        >
          <Campo rotulo="Nome do cálculo">
            <input name="nome" defaultValue={r.nome} maxLength={80} required autoFocus />
          </Campo>
        </Dialogo>
      )}
      {registrando && consumos.length > 0 && (
        <Dialogo
          titulo={`Registrar consumo de ${totalConsumo}`}
          botao="Registrar"
          aoFechar={() => setRegistrando(false)}
          aoEnviar={async (d) => {
            const { ids } = await api<{ ids: number[] }>('POST', '/movimentacoes/consumos', {
              detalhe: texto(d, 'detalhe'),
              rolos: consumos.map((c) => ({ filamentoId: c.filamento.id, gramas: c.gramas })),
            });
            avisar(
              `Consumo registrado: ${consumos.map((c) => `${gramasTexto(c.gramas)} de ${nomeFilamento(c.filamento)} ${numeroRolo(c.filamento.id)}`).join(', ')}.`,
              ids,
            );
            await recarregar();
          }}
        >
          <ul className="trajeto">
            {consumos.map(({ filamento: f, gramas }) => (
              <li key={f.id}>
                {gramasTexto(gramas)} de {nomeFilamento(f)} {numeroRolo(f.id)}. Vão restar {gramasTexto(f.saldoG - gramas)}.
              </li>
            ))}
          </ul>
          <Campo rotulo="Descrição para o histórico (opcional)">
            <input name="detalhe" defaultValue={r.nome} maxLength={200} />
          </Campo>
        </Dialogo>
      )}
    </div>
  );
}

interface PropsSalvos {
  calculos?: Calculo[];
  erro?: string;
  recarregar: () => Promise<void>;
  podeAbrir: boolean;
  aoAbrir: (c: Calculo) => void;
}

function CalculosSalvos({ calculos, erro, recarregar, podeAbrir, aoAbrir }: PropsSalvos) {
  const [busca, setBusca] = useState('');
  const [excluindo, setExcluindo] = useState<Calculo>();
  const minusculas = (s: string) => s.toLocaleLowerCase('pt-BR');
  const visiveis = calculos?.filter((c) => minusculas(c.nome).includes(minusculas(busca.trim())));

  return (
    <section className="salvos">
      <h2>Cálculos salvos</h2>
      <Erro>{erro}</Erro>
      {calculos && calculos.length > 0 && (
        <Campo rotulo="Buscar pelo nome">
          <input type="search" value={busca} onChange={(e) => setBusca(e.target.value)} />
        </Campo>
      )}
      {visiveis?.length === 0 && (
        <p className="vazio">
          {calculos?.length ? 'Nenhum cálculo com esse nome.' : 'Use Salvar cálculo para guardar um resultado aqui.'}
        </p>
      )}
      <ul className="lista">
        {visiveis?.map((c) => (
          <li key={c.id}>
            <div className="descricao">
              <h3>{c.nome}</h3>
              <p>
                {c.filamento} · {c.valores.pesoG.toLocaleString('pt-BR')} g · {duracao(c.valores.horas)} ·{' '}
                {c.impressora}
              </p>
              <p>
                {dataHora(c.criadoEm)}, por {c.usuario}
              </p>
            </div>
            <div className="saldo">
              <strong>{reais(c.vendaCentavos / 100)}</strong> venda
              <span>{reais(c.custoCentavos / 100)} custo</span>
            </div>
            <div className="botoes">
              {podeAbrir && (
                <button onClick={() => aoAbrir(c)} aria-label={`Abrir ${c.nome}`}>
                  Abrir
                </button>
              )}
              {c.podeExcluir && (
                <button onClick={() => setExcluindo(c)} aria-label={`Excluir ${c.nome}`}>
                  Excluir
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {excluindo && (
        <Dialogo
          titulo={`Excluir ${excluindo.nome}?`}
          botao="Excluir"
          perigo
          aoFechar={() => setExcluindo(undefined)}
          aoEnviar={async () => {
            await api('DELETE', `/calculos/${excluindo.id}`);
            await recarregar();
          }}
        >
          <p>O cálculo será apagado e não poderá ser recuperado. O estoque não muda.</p>
        </Dialogo>
      )}
    </section>
  );
}
