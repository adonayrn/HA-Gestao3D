import { useState } from 'react';
import { api, ErroApi, type Filamento, gramasTexto, nomeFilamento, numeroRolo, type Pendencia } from './api.ts';
import { avisar } from './avisos.tsx';
import { CampoFilamento } from './CampoFilamento.tsx';
import { Campo, Dialogo } from './ui.tsx';

const MAX_ROLOS = 16;

type Previsto = Pendencia['filamentos'][number];
interface Linha {
  chave: number;
  /** Filamento informado pela impressora. Sem ele, a linha foi acrescentada pela pessoa. */
  previsto?: Previsto;
  filamentoId?: number;
  gramas: string;
}

interface Props {
  /** Cópia de quando a janela abriu: as atualizações da Bancada não mudam o que está sendo conferido. */
  pendencia: Pendencia;
  filamentos: Filamento[];
  aoFechar: () => void;
  /** Busca as listas de novo. */
  aoMudar: () => void;
}

const nomeRolo = (f: Filamento) => `${nomeFilamento(f)} ${numeroRolo(f.id)}`;

function tituloDe({ previsto: p }: Linha, n: number) {
  if (!p) return `Rolo ${n + 1}`;
  const lugar = p.espaco ? `Espaço ${p.espaco}` : p.externo ? 'Fora do AMS' : 'Espaço não identificado';
  return [lugar, p.material].filter(Boolean).join(' · ');
}

/** Confere e grava o consumo de uma impressão que terminou. */
export function ConsumoImpressao({ pendencia: p, filamentos, aoFechar, aoMudar }: Props) {
  const [linhas, setLinhas] = useState<Linha[]>(() =>
    p.filamentos.length > 0
      ? p.filamentos.map((f, chave) => ({ chave, previsto: f, filamentoId: f.filamentoId ?? undefined, gramas: String(f.sugeridoG) }))
      : [{ chave: 0, gramas: '' }],
  );
  const [descartando, setDescartando] = useState(false);
  const mudar = (chave: number, m: Partial<Linha>) => setLinhas(linhas.map((l) => (l.chave === chave ? { ...l, ...m } : l)));

  const rolo = (id?: number) => filamentos.find((f) => f.id === id);
  const registrado = (id?: number) => p.registrados.find((r) => r.filamentoId === id)?.gramas ?? 0;
  /** Um item por rolo: os gramas de linhas com o mesmo rolo são somados. */
  const rolos = [...new Set(linhas.flatMap((l) => (rolo(l.filamentoId) ? [l.filamentoId!] : [])))]
    .map((filamentoId) => {
      const dele = linhas.filter((l) => l.filamentoId === filamentoId);
      return {
        filamento: rolo(filamentoId)!,
        gramas: dele.reduce((s, l) => s + Number(l.gramas), 0),
        indices: dele.flatMap((l) => (l.previsto ? [l.previsto.indice] : [])),
      };
    })
    .filter((r) => r.gramas > 0);
  const total = linhas.reduce((s, l) => s + Number(l.gramas), 0);

  async function registrar() {
    if (linhas.some((l) => !Number.isInteger(Number(l.gramas)) || Number(l.gramas) < 0)) throw new Error('Informe os gramas em números inteiros.');
    if (linhas.some((l) => Number(l.gramas) > 0 && !rolo(l.filamentoId))) throw new Error('Escolha o rolo de cada filamento usado.');
    if (rolos.length > MAX_ROLOS) throw new Error(`Registre no máximo ${MAX_ROLOS} rolos por impressão.`);
    const semSaldo = rolos.find((r) => r.gramas > r.filamento.saldoG);
    if (semSaldo) {
      const { filamento } = semSaldo;
      throw new Error(`${nomeRolo(filamento)} tem só ${gramasTexto(filamento.saldoG)}. Diminua os gramas ou escolha outro rolo.`);
    }
    const { ids } = await gravar<{ ids: number[] }>('consumo', {
      rolos: rolos.map((r) => ({
        filamentoId: r.filamento.id,
        gramas: r.gramas,
        registradoG: registrado(r.filamento.id),
        indices: r.indices,
      })),
    });
    const [unico] = rolos;
    avisar(
      rolos.length === 1 && unico
        ? `${gramasTexto(total)} retirados de ${nomeRolo(unico.filamento)}. Restam ${gramasTexto(unico.filamento.saldoG - total)}.`
        : `${gramasTexto(total)} registrados em ${rolos.length} rolos.`,
      ids,
    );
    aoMudar();
  }

  async function gravar<T>(acao: 'consumo' | 'descarte', corpo?: unknown) {
    try {
      return await api<T>('POST', `/impressoes/${p.id}/${acao}`, corpo);
    } catch (e) {
      // Outra pessoa registrou ou o saldo mudou: a Bancada, atrás da janela, já mostra o certo.
      if (e instanceof ErroApi && e.status === 409) aoMudar();
      throw e;
    }
  }

  return (
    <>
      <Dialogo
        titulo="Registrar consumo da impressão"
        botao={total > 0 ? `Registrar ${gramasTexto(total)}` : 'Registrar'}
        cancelar="Deixar para depois"
        desligado={!(total > 0)}
        aoFechar={aoFechar}
        aoEnviar={registrar}
      >
        <div className="consumo">
          <p>
            <strong>{p.nome}</strong>, em {p.impressora}. Os gramas são a previsão do fatiamento, não uma medição.
          </p>
          {p.resultado === 'interrompida' && (
            <p className="aviso">Impressão cancelada ou com falha em {p.progresso} %. Os gramas são uma estimativa.</p>
          )}
          {p.resultado === 'incerto' && <p className="aviso">O fim desta impressão não foi confirmado. Os gramas são uma estimativa.</p>}
          {p.progressoInicial > 0 && (
            <p className="aviso">
              O acompanhamento começou em {p.progressoInicial} %. Confira se parte do consumo já foi registrada.
            </p>
          )}
          {p.filamentos.length === 0 && <p className="aviso">O peso não veio da impressora. Informe os gramas.</p>}
          {p.gravados.length > 0 && (
            <p>
              Já gravado nesta impressão:{' '}
              {p.gravados
                .map((g) => {
                  const f = rolo(g.filamentoId);
                  return `${gramasTexto(g.gramas)} de ${f ? nomeRolo(f) : numeroRolo(g.filamentoId)}`;
                })
                .join(', ')}
              .
            </p>
          )}
          {linhas.map((l, n) => {
            const f = rolo(l.filamentoId);
            const doRolo = rolos.find((r) => r.filamento.id === f?.id);
            const repetido = f && linhas.some((x) => x !== l && x.filamentoId === f.id);
            const titulo = tituloDe(l, n);
            return (
              <div key={l.chave} className="linha-consumo" role="group" aria-label={titulo}>
                <h3>{titulo}</h3>
                {l.previsto && (
                  <p className="nota">
                    {l.previsto.corHex && (
                      <>
                        <span className="amostra" style={{ background: l.previsto.corHex }} aria-hidden="true" />
                        {l.previsto.corHex} ·{' '}
                      </>
                    )}
                    previsto {gramasTexto(l.previsto.previstoG)}
                    {l.previsto.achadoPelaCor && ' · achado pela cor'}
                  </p>
                )}
                <div className="item-calculo">
                  <CampoFilamento
                    filamentos={filamentos}
                    rotulo="Rolo"
                    vazio="Escolha o rolo"
                    valor={f?.id}
                    soComSaldo
                    obrigatorio={Number(l.gramas) > 0}
                    aoMudar={(filamentoId) => mudar(l.chave, { filamentoId })}
                  />
                  <Campo rotulo="Gramas usados">
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      step="1"
                      value={l.gramas}
                      onChange={(e) => mudar(l.chave, { gramas: e.target.value })}
                    />
                  </Campo>
                  {!l.previsto && linhas.length > 1 && (
                    <button type="button" aria-label={`Tirar ${titulo}`} onClick={() => setLinhas(linhas.filter((x) => x !== l))}>
                      Tirar
                    </button>
                  )}
                </div>
                {registrado(f?.id) > 0 && (
                  <p className="aviso">Já registrado desde o início: {gramasTexto(registrado(f?.id))}. Informe só o que falta.</p>
                )}
                {repetido && <p className="nota">Os gramas deste rolo serão somados.</p>}
                {doRolo && doRolo.gramas > doRolo.filamento.saldoG && (
                  <p className="aviso">
                    {nomeRolo(doRolo.filamento)} tem só {gramasTexto(doRolo.filamento.saldoG)}.
                  </p>
                )}
              </div>
            );
          })}
          <div className="botoes">
            {linhas.length < MAX_ROLOS && (
              <button
                type="button"
                onClick={() => setLinhas([...linhas, { chave: Math.max(...linhas.map((l) => l.chave)) + 1, gramas: '' }])}
              >
                Adicionar rolo
              </button>
            )}
            <button type="button" onClick={() => setDescartando(true)}>
              Descartar
            </button>
          </div>
          {!(total > 0) && <p className="nota">Nada a registrar? Use Descartar.</p>}
        </div>
      </Dialogo>
      {descartando && (
        <Dialogo
          titulo="Descartar este consumo?"
          botao="Descartar"
          perigo
          aoFechar={() => setDescartando(false)}
          aoEnviar={async () => {
            await gravar('descarte');
            avisar(`Consumo de ${p.nome} descartado. O estoque não mudou.`);
            aoMudar();
            aoFechar();
          }}
        >
          <p>O estoque não muda e a pendência some.</p>
        </Dialogo>
      )}
    </>
  );
}
