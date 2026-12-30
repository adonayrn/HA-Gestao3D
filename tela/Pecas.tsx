import { useEffect, useRef, useState } from 'react';
import { ehArquivo3d, extensaoDe, FORMATO_INVALIDO, temMiniatura } from '../compartilhado/arquivo3d.ts';
import { acervoMudou, api, lerArquivo, mensagem, type Pastas, type Peca, useDados, usePastas } from './api.ts';
import { avisar } from './avisos.tsx';
import { memorizar, useMemoria } from './memoria.ts';
import { criarMiniatura } from './miniatura.ts';
import { Campo, Dialogo, Erro, numero, Pagina, texto } from './ui.tsx';

const dadosPeca = (d: FormData) => ({
  nome: texto(d, 'nome'),
  pesoG: texto(d, 'peso') ? numero(d, 'peso') : null,
  // Sem o campo, por falha ao carregar as pastas, a peça continua onde está.
  ...(d.has('pasta') && { pastaId: Number(texto(d, 'pasta')) || null }),
});

const STL_MAX_BYTES = 50 * 1024 * 1024;
const DICA_ARQUIVO = 'STL, 3MF, OBJ, STEP e outros formatos 3D, até 50 MB.';
const tamanho = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

const Miniatura = ({ peca: p }: { peca: Peca }) => (
  <img src={`api/pecas/${p.id}/miniatura?v=${p.miniatura}`} alt="" loading="lazy" draggable={false} />
);

const Baixar = ({ peca: p }: { peca: Peca }) => (
  <a className="botao" href={`api/pecas/${p.id}/stl`} download aria-label={`Baixar o arquivo 3D de ${p.nome}`}>
    Baixar
  </a>
);

/** Arquivos que já falharam: só tentamos de novo quando o sistema for reaberto. */
const semImagem = new Set<string>();
const chaveStl = (p: Peca) => `${p.id}-${p.stlArquivo}-${p.stlBytes}`;

/** Cria, uma por vez, as miniaturas dos arquivos guardados antes de elas existirem. */
function useMiniaturas(pecas: Peca[] | undefined, recarregar: () => Promise<void>) {
  const falta = pecas?.find((p) => p.stlArquivo && temMiniatura(p.stlArquivo) && !p.miniatura && !semImagem.has(chaveStl(p)));
  const chave = falta && chaveStl(falta);
  const arquivo = falta?.stlArquivo ?? '';
  const [, setFalhas] = useState(0);
  useEffect(() => {
    if (!chave) return;
    const controle = new AbortController();
    const id = Number(chave.split('-')[0]);
    void (async () => {
      try {
        await criarMiniatura(id, arquivo, await lerArquivo(`/pecas/${id}/stl`, controle.signal));
      } catch {
        if (controle.signal.aborted) return;
        semImagem.add(chave);
        setFalhas((n) => n + 1);
        return;
      }
      if (!controle.signal.aborted) await recarregar();
    })();
    return () => controle.abort();
  }, [chave, arquivo, recarregar]);
}

function semMiniatura(p: Peca) {
  if (!p.stlArquivo) return 'Sem arquivo 3D';
  if (temMiniatura(p.stlArquivo) && !semImagem.has(chaveStl(p))) return 'Criando miniatura…';
  return `${extensaoDe(p.stlArquivo).toUpperCase()}, sem miniatura`;
}

type Pasta = Pastas['pastas'][number];

/** O Acervo inteiro, uma pasta ou as peças sem pasta, conforme `sub`. */
export function Pecas({ sub }: { sub: string }) {
  const { dados: grupos, erro: erroPastas, recarregar: recarregarPastas } = usePastas();
  const { dados: pecas, erro, recarregar } = useDados<Peca[]>('/pecas');
  const [editando, setEditando] = useState<Peca | 'nova'>();
  const [excluindo, setExcluindo] = useState<Peca>();
  const [nomeando, setNomeando] = useState<Pasta | 'nova'>();
  const [excluindoPasta, setExcluindoPasta] = useState<Pasta>();
  const pastas = grupos?.pastas ?? [];
  const pasta = pastas.find((p) => String(p.id) === sub);
  const semPasta = sub === 'sem-pasta';
  const perdida = Boolean(grupos && sub && !semPasta && !pasta);
  const visiveis = pecas?.filter((p) => (semPasta ? !p.pastaId : !sub || String(p.pastaId) === sub));
  useMiniaturas(pecas, recarregar);
  /** Peça escolhida na busca do topo. */
  const [foco] = useMemoria<number | undefined>('acervo-foco', undefined);
  const carregou = Boolean(pecas);
  useEffect(() => {
    if (!foco || !carregou) return;
    memorizar('acervo-foco', undefined);
    document.getElementById(`peca-${foco}`)?.scrollIntoView({ block: 'center' });
  }, [foco, carregou]);

  async function mover(p: Peca, pastaId: number | null) {
    const levar = async (destino: number | null) => {
      await api('PUT', `/pecas/${p.id}/pasta`, { pastaId: destino });
      acervoMudou();
    };
    try {
      await levar(pastaId);
      const nome = pastas.find((x) => x.id === pastaId)?.nome;
      avisar(nome ? `${p.nome} foi para a pasta ${nome}.` : `${p.nome} ficou sem pasta.`, [], () => levar(p.pastaId));
    } catch (e) {
      avisar(mensagem(e));
    }
    await recarregar();
  }

  return (
    <Pagina
      titulo={pasta?.nome ?? (semPasta ? 'Sem pasta' : 'Acervo STL')}
      acao={
        <div className="botoes">
          {pasta && (
            <>
              <button onClick={() => setNomeando(pasta)}>Renomear</button>
              <button onClick={() => setExcluindoPasta(pasta)}>Excluir pasta</button>
            </>
          )}
          <button onClick={() => setNomeando('nova')}>Nova pasta</button>
          <button className="principal" onClick={() => setEditando('nova')}>
            Nova peça
          </button>
        </div>
      }
    >
      <Erro>{erro ?? erroPastas}</Erro>
      {perdida && (
        <p className="vazio">
          Esta pasta não existe mais. <a href="#/pecas">Ver todo o Acervo</a>
        </p>
      )}
      {!perdida && visiveis?.length === 0 && (
        <p className="vazio">
          {pecas?.length === 0
            ? 'Cadastre uma peça e envie o arquivo 3D para guardá-lo aqui.'
            : semPasta
              ? 'Todas as peças estão em pastas.'
              : 'Esta pasta está vazia. Crie uma peça aqui ou escolha a pasta no cartão de outra peça.'}
        </p>
      )}
      <ul className="acervo">
        {visiveis?.map((p) => (
          <li key={p.id} id={`peca-${p.id}`} className={p.id === foco ? 'achada' : undefined}>
            <div className="imagem">
              {p.miniatura ? (
                <Miniatura peca={p} />
              ) : (
                <span>{semMiniatura(p)}</span>
              )}
            </div>
            <div className="descricao">
              <h2>{p.nome}</h2>
              <p>{p.pesoG ? `${p.pesoG.toLocaleString('pt-BR')} g por unidade` : 'Peso não informado'}</p>
              {p.stlArquivo && (
                <p>
                  {p.stlArquivo} · {tamanho(p.stlBytes ?? 0)}
                </p>
              )}
            </div>
            {pastas.length > 0 && (
              <select
                aria-label={`Pasta de ${p.nome}`}
                value={p.pastaId ?? ''}
                onChange={(e) => void mover(p, Number(e.target.value) || null)}
              >
                <OpcoesPasta pastas={pastas} />
              </select>
            )}
            <div className="botoes">
              {p.stlArquivo && <Baixar peca={p} />}
              <button onClick={() => setEditando(p)} aria-label={`Editar ${p.nome}`}>
                Editar
              </button>
              <button onClick={() => setExcluindo(p)} aria-label={`Excluir ${p.nome}`}>
                Excluir
              </button>
            </div>
          </li>
        ))}
      </ul>
      {editando && (
        <FormPeca
          peca={editando === 'nova' ? undefined : editando}
          pastaId={pasta?.id}
          aoFechar={() => setEditando(undefined)}
          aoSalvar={recarregar}
        />
      )}
      {excluindo && (
        <Dialogo
          titulo={`Excluir ${excluindo.nome}?`}
          botao="Excluir"
          perigo
          aoFechar={() => setExcluindo(undefined)}
          aoEnviar={async () => {
            await api('DELETE', `/pecas/${excluindo.id}`);
            acervoMudou();
            await recarregar();
          }}
        >
          <p>
            A peça sai da lista de escolha. O nome continua aparecendo no histórico.
            {excluindo.stlArquivo && ' O arquivo 3D será apagado e não poderá ser recuperado.'}
          </p>
        </Dialogo>
      )}
      {nomeando && (
        <Dialogo
          titulo={nomeando === 'nova' ? 'Nova pasta' : `Renomear ${nomeando.nome}`}
          botao="Salvar"
          aoFechar={() => setNomeando(undefined)}
          aoEnviar={async (d) => {
            const dados = { nome: texto(d, 'nome') };
            if (nomeando === 'nova') {
              const { id } = await api<{ id: number }>('POST', '/pastas', dados);
              // Antes de abrir, para a pasta nova já estar na lista.
              await recarregarPastas();
              window.location.hash = `#/pecas/${id}`;
            } else {
              await api('PUT', `/pastas/${nomeando.id}`, dados);
            }
            acervoMudou();
          }}
        >
          <Campo rotulo="Nome da pasta">
            <input name="nome" defaultValue={nomeando === 'nova' ? '' : nomeando.nome} maxLength={60} required autoFocus />
          </Campo>
        </Dialogo>
      )}
      {excluindoPasta && (
        <Dialogo
          titulo={`Excluir a pasta ${excluindoPasta.nome}?`}
          botao="Excluir"
          perigo
          aoFechar={() => setExcluindoPasta(undefined)}
          aoEnviar={async () => {
            await api('DELETE', `/pastas/${excluindoPasta.id}`);
            window.location.hash = '#/pecas';
            acervoMudou();
            await recarregar();
          }}
        >
          <p>Nenhuma peça é apagada: as que estão nesta pasta ficam sem pasta.</p>
        </Dialogo>
      )}
    </Pagina>
  );
}

const OpcoesPasta = ({ pastas }: { pastas: Pasta[] }) => (
  <>
    <option value="">Sem pasta</option>
    {pastas.map((p) => (
      <option key={p.id} value={p.id}>
        {p.nome}
      </option>
    ))}
  </>
);

interface PropsFormPeca {
  /** Peça em edição. */
  peca?: Peca;
  /** Pasta aberta, em que a peça nova entra. */
  pastaId?: number;
  aoFechar: () => void;
  aoSalvar: () => unknown;
}

export function FormPeca({ peca, pastaId, aoFechar, aoSalvar }: PropsFormPeca) {
  const { dados: grupos } = usePastas();
  // Se a peça foi criada mas o envio do arquivo falhou, a nova tentativa continua na mesma peça.
  const criada = useRef<number>(undefined);

  async function salvar(d: FormData) {
    const stl = d.get('stl');
    const enviar = stl instanceof File && stl.size > 0;
    if (enviar && !ehArquivo3d(stl.name)) throw new Error(FORMATO_INVALIDO);
    if (enviar && stl.size > STL_MAX_BYTES) throw new Error('O arquivo 3D pode ter até 50 MB.');
    const id = peca?.id ?? criada.current;
    try {
      if (id) await api('PUT', `/pecas/${id}`, dadosPeca(d));
      else criada.current = (await api<{ id: number }>('POST', '/pecas', dadosPeca(d))).id;
      const rota = `/pecas/${id ?? criada.current}/stl`;
      if (enviar) {
        await api('PUT', rota, stl);
        // Sem a imagem, a peça continua valendo: o Acervo tenta de novo.
        await criarMiniatura((id ?? criada.current)!, stl.name, await stl.arrayBuffer()).catch(() => undefined);
      }
      else if (d.has('removerStl')) await api('DELETE', rota);
      avisar(`Peça ${texto(d, 'nome')} salva.`);
    } finally {
      acervoMudou();
      await aoSalvar();
    }
  }

  return (
    <Dialogo
      titulo={peca ? 'Editar peça' : 'Nova peça'}
      botao="Salvar"
      aoFechar={aoFechar}
      aoEnviar={salvar}
    >
      <div className="grade">
        <Campo rotulo="Nome">
          <input name="nome" defaultValue={peca?.nome} maxLength={80} required />
        </Campo>
        <Campo rotulo="Peso por unidade em g (opcional)">
          <input name="peso" type="number" inputMode="numeric" min="1" max="1000000" step="1" defaultValue={peca?.pesoG ?? ''} />
        </Campo>
        {grupos && grupos.pastas.length > 0 && (
          <Campo rotulo="Pasta">
            <select name="pasta" defaultValue={(peca ? peca.pastaId : pastaId) ?? ''}>
              <OpcoesPasta pastas={grupos.pastas} />
            </select>
          </Campo>
        )}
      </div>
      <div className="arquivo">
        <Campo
          rotulo={peca?.stlArquivo ? 'Trocar o arquivo 3D' : 'Arquivo 3D (opcional)'}
          dica={peca?.stlArquivo ? `Atual: ${peca.stlArquivo}. ${DICA_ARQUIVO}` : DICA_ARQUIVO}
        >
          {/* Sem `accept`: há celulares que bloqueiam extensões que não conhecem. */}
          <input name="stl" type="file" />
        </Campo>
        {peca?.stlArquivo && (
          <label className="opcao">
            <input type="checkbox" name="removerStl" />
            <span>Remover o arquivo atual</span>
          </label>
        )}
      </div>
    </Dialogo>
  );
}

const OUTRA = 'outra';

/** Escolha da peça no consumo. O nome vai no campo `detalhe`, que fica gravado no histórico. */
export function CampoPeca({ aoEscolher }: { aoEscolher?: (p?: Peca) => void }) {
  const { dados: pecas, erro } = useDados<Peca[]>('/pecas');
  const [escolha, setEscolha] = useState('');
  const buscar = (id: string) => pecas?.find((p) => String(p.id) === id);

  return (
    <>
      <Campo rotulo="Peça (opcional)" dica={pecas?.length === 0 ? 'Cadastre no menu Acervo STL para escolher aqui.' : undefined}>
        <select
          value={escolha}
          onChange={(e) => {
            setEscolha(e.target.value);
            aoEscolher?.(buscar(e.target.value));
          }}
        >
          <option value="">Nenhuma</option>
          {pecas?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.nome}
            </option>
          ))}
          <option value={OUTRA}>Outra</option>
        </select>
      </Campo>
      {escolha === OUTRA ? (
        <Campo rotulo="Qual peça?">
          <input name="detalhe" maxLength={200} required />
        </Campo>
      ) : (
        <input type="hidden" name="detalhe" value={buscar(escolha)?.nome ?? ''} />
      )}
      <Erro>{erro}</Erro>
    </>
  );
}
