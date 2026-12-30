import { useState } from 'react';
import { api, type Filamento, GRADE_MAX, type Local, nomeVaga, partesDe, type TipoLocal, TIPOS_LOCAL } from './api.ts';
import { Campo, Dialogo, numero, texto } from './ui.tsx';

export function dadosLocal(d: FormData) {
  const tipo = texto(d, 'tipoLocal');
  const comum = { tipo, identificacao: texto(d, 'identificacao'), observacao: texto(d, 'observacao') };
  if (tipo !== 'armario') {
    return { ...comum, linhas: numero(d, 'linhas'), colunas: numero(d, 'colunas'), armarioId: numero(d, 'armario') || null };
  }
  // Sem partes novas, linhas e colunas não aparecem nem são usadas.
  const partes = (nome: string) => ({
    quantidade: numero(d, nome),
    antes: numero(d, `${nome}-antes`),
    linhas: numero(d, `${nome}-linhas`) || 1,
    colunas: numero(d, `${nome}-colunas`) || 1,
  });
  return { ...comum, prateleiras: partes('prateleiras'), gavetas: partes('gavetas') };
}

/** Espaços da grade sem rolo. O espaço do próprio filamento conta como livre. */
export function vagasLivres(local: Pick<Local, 'linhas' | 'colunas'> & { id?: number }, filamentos: Filamento[], proprio?: number) {
  const ocupadas = new Set(filamentos.filter((f) => f.localId === local.id && f.saldoG > 0 && f.id !== proprio).map((f) => f.posicao));
  const vagas: string[] = [];
  for (let l = 1; l <= local.linhas; l++) {
    for (let c = 1; c <= local.colunas; c++) if (!ocupadas.has(nomeVaga(l, c))) vagas.push(nomeVaga(l, c));
  }
  return vagas;
}

interface PropsPosicao {
  local?: Pick<Local, 'linhas' | 'colunas'> & { id?: number };
  filamentos?: Filamento[];
  /** Filamento que está mudando de lugar. */
  proprio?: number;
  valor?: string;
}

/** Lista de espaços livres. Local antigo, ainda sem linhas e colunas, continua com texto livre. */
export function CampoPosicao({ local, filamentos = [], proprio, valor = '' }: PropsPosicao) {
  if (local?.linhas) {
    const vagas = vagasLivres(local, filamentos, proprio);
    return (
      <Campo rotulo="Posição no local" dica={vagas.length === 0 ? 'Todos os espaços estão ocupados.' : undefined}>
        <select name="posicao" defaultValue={vagas.includes(valor) ? valor : ''}>
          <option value="">Sem posição</option>
          {vagas.map((v) => (
            <option key={v} value={v}>
              {v.replace('linha', 'Linha')}
            </option>
          ))}
        </select>
      </Campo>
    );
  }
  return (
    <Campo rotulo="Posição no local (opcional)">
      <input name="posicao" placeholder="Lado esquerdo, 2ª fileira" defaultValue={valor} maxLength={80} />
    </Campo>
  );
}

/** Pede o que falta para o local ter espaços desenhados. */
export function NotaDeGrade({ local }: { local: Local }) {
  if (local.tipo === 'armario') return <p className="nota">Informe as prateleiras e gavetas no menu Locais.</p>;
  return local.linhas ? null : <p className="nota">Informe linhas e colunas no menu Locais para usar a grade.</p>;
}

interface PropsLocal {
  local?: Local;
  /** Todos os locais, para escolher o armário e contar as divisões dele. */
  locais?: Local[];
  /** Falso quando o rolo vai direto para o local: um armário precisa das divisões antes. */
  comArmario?: boolean;
  aoMudarGrade?: (campo: 'linhas' | 'colunas', valor: number) => void;
}

const PARTES = { prateleiras: ['prateleira', 'Prateleiras'], gavetas: ['gaveta', 'Gavetas'] } as const;
const PARTES_MAX = 20;

/** Quantas prateleiras ou gavetas o armário tem. Linhas e colunas só aparecem quando há partes novas. */
function CamposPartes({ nome, atuais }: { nome: keyof typeof PARTES; atuais: number }) {
  const [quantidade, setQuantidade] = useState(atuais ? String(atuais) : '');
  const [tipo, titulo] = PARTES[nome];
  const novas = Math.min(Number(quantidade), PARTES_MAX) - atuais;
  const medida = (campo: 'linhas' | 'colunas', rotulo: string) => (
    <Campo rotulo={rotulo}>
      <input name={`${nome}-${campo}`} type="number" inputMode="numeric" min="1" max={GRADE_MAX} step="1" required />
    </Campo>
  );
  return (
    <fieldset>
      <legend>{titulo}</legend>
      <input type="hidden" name={`${nome}-antes`} value={atuais} />
      <div className="partes-campos">
        <Campo rotulo="Quantas">
          <input
            name={nome}
            type="number"
            inputMode="numeric"
            min="0"
            max={PARTES_MAX}
            step="1"
            placeholder="0"
            value={quantidade}
            onChange={(e) => setQuantidade(e.target.value)}
          />
        </Campo>
        {novas > 0 && medida('linhas', 'Linhas')}
        {novas > 0 && medida('colunas', 'Colunas')}
      </div>
      {novas > 0 && (
        <p className="nota">
          {atuais ? `Linhas e colunas valem só para o que é novo (${novas}).` : `Linhas e colunas de cada ${tipo}.`}
        </p>
      )}
      {novas < 0 && <p className="nota">As últimas saem do armário, só se estiverem vazias.</p>}
    </fieldset>
  );
}

interface PropsForm {
  /** Vazio: cadastra um local novo. */
  local?: Local;
  locais?: Local[];
  aoFechar: () => void;
  aoSalvar: () => unknown;
}

/** Janela de cadastro e edição do local. */
export function FormLocal({ local, locais, aoFechar, aoSalvar }: PropsForm) {
  return (
    <Dialogo
      titulo={local ? `Editar ${local.caminho}` : 'Novo local'}
      botao="Salvar"
      aoFechar={aoFechar}
      aoEnviar={async (d) => {
        await (local ? api('PUT', `/locais/${local.id}`, dadosLocal(d)) : api('POST', '/locais', dadosLocal(d)));
        await aoSalvar();
      }}
    >
      <CamposLocal local={local} locais={locais} />
    </Dialogo>
  );
}

export function CamposLocal({ local, locais = [], comArmario = true, aoMudarGrade }: PropsLocal) {
  const [tipo, setTipo] = useState<TipoLocal>(local?.tipo ?? 'prateleira');
  const partes = local ? partesDe(locais, local.id) : [];
  const armarios = locais.filter((l) => l.tipo === 'armario' && l.id !== local?.id);
  // Armário com divisões não muda de tipo, e o que está em um armário não vira armário.
  const tipos = Object.entries(TIPOS_LOCAL).filter(([v]) =>
    partes.length ? v === 'armario' : v !== 'armario' || (comArmario && !local?.armarioId),
  );
  const medida = (campo: 'linhas' | 'colunas', rotulo: string) => (
    <Campo rotulo={rotulo}>
      <input
        name={campo}
        type="number"
        inputMode="numeric"
        min="1"
        max={GRADE_MAX}
        step="1"
        defaultValue={local?.[campo] || ''}
        onChange={(e) => aoMudarGrade?.(campo, Number(e.target.value))}
        required
      />
    </Campo>
  );
  return (
    <>
      <div className="grade">
        <Campo rotulo="Tipo de local" dica={comArmario ? undefined : 'Um armário é cadastrado no menu Locais.'}>
          <select name="tipoLocal" value={tipo} onChange={(e) => setTipo(e.target.value as TipoLocal)}>
            {tipos.map(([v, nome]) => (
              <option key={v} value={v}>
                {nome}
              </option>
            ))}
          </select>
        </Campo>
        <Campo rotulo="Identificação">
          <input
            name="identificacao"
            placeholder={{ armario: 'Armário 1', prateleira: 'Prateleira 1', gaveta: 'Gaveta 3' }[tipo]}
            defaultValue={local?.identificacao}
            maxLength={80}
            required
          />
        </Campo>
        {tipo !== 'armario' && (
          <>
            {armarios.length > 0 && (
              <Campo rotulo="Fica em">
                <select name="armario" defaultValue={local?.armarioId ?? ''}>
                  <option value="">Nenhum armário</option>
                  {armarios.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.identificacao}
                    </option>
                  ))}
                </select>
              </Campo>
            )}
            {medida('linhas', 'Linhas')}
            {medida('colunas', 'Colunas')}
          </>
        )}
        <Campo rotulo="Observação (opcional)">
          <input name="observacao" placeholder="Perto da impressora" defaultValue={local?.observacao} maxLength={200} />
        </Campo>
      </div>
      {tipo === 'armario' && (
        <>
          <CamposPartes nome="prateleiras" atuais={partes.filter((p) => p.tipo === 'prateleira').length} />
          <CamposPartes nome="gavetas" atuais={partes.filter((p) => p.tipo === 'gaveta').length} />
          {local && partes.length === 0 && (
            <p className="nota">Os rolos deste armário continuam nele até você mover cada um para uma prateleira ou gaveta.</p>
          )}
        </>
      )}
    </>
  );
}
