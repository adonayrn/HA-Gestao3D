import { useId, useRef, useState } from 'react';
import { api, type Filamento, GRADE_MAX, type Local, locaisDeRolo, nomeFilamento, numeroRolo, useDados } from './api.ts';
import { avisar } from './avisos.tsx';
import { CampoPosicao, CamposLocal, dadosLocal } from './CamposLocal.tsx';
import { CampoCorPrincipal, CampoMarca, CampoMaterial, CampoSegundaCor, CampoTipo, dadosListas } from './CamposCorMarca.tsx';
import { Campo, Dialogo, gramas, numero, texto } from './ui.tsx';

/** Novo é o rolo ainda cheio. O primeiro consumo o passa para os usados. */
const ehNovo = (f: Filamento) => f.saldoG >= f.quantidadeG;

const EMBALAGENS = { '': '', caixa: 'Novo na caixa', saco: 'Saco a vácuo com sílica' };

function hoje() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

interface PropsForm {
  /** Filamento em edição. */
  filamento?: Filamento;
  /** Filamento copiado: preenche um cadastro novo. */
  modelo?: Filamento;
  /** Espaço em que o rolo novo foi solto. */
  destino?: { localId: number; posicao: string };
  todos: Filamento[];
  aoFechar: () => void;
  aoSalvar: () => unknown;
}

export function FormFilamento({ filamento: f, modelo, destino, todos, aoFechar, aoSalvar }: PropsForm) {
  const { dados: todosLocais } = useDados<Local[]>('/locais');
  const locais = todosLocais && locaisDeRolo(todosLocais);
  const base = f ?? modelo;
  const [local, setLocal] = useState(String(destino?.localId ?? modelo?.localId ?? ''));
  // O local do rolo copiado pode ter sido excluído: nesse caso, pede outro.
  const escolhido = local === 'novo' || locais?.some((l) => String(l.id) === local) ? local : '';
  // Se o local novo foi criado mas o filamento falhou, a nova tentativa reaproveita o local.
  const criado = useRef<{ chave: string; id: number }>(undefined);
  const idLojas = useId();
  const lojas = [...new Set(todos.map((x) => x.loja))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  const semLocais = locais?.length === 0;
  const localNovo = semLocais || escolhido === 'novo';
  const [grade, setGrade] = useState({ linhas: 0, colunas: 0 });
  const gradePronta = [grade.linhas, grade.colunas].every((n) => Number.isInteger(n) && n >= 1 && n <= GRADE_MAX);

  async function salvar(d: FormData) {
    const dados = {
      ...dadosListas(d),
      loja: texto(d, 'loja'),
      precoCentavos: Math.round(numero(d, 'preco') * 100),
      dataCompra: texto(d, 'data'),
      quantidadeG: gramas(d, 'quantidade'),
      embalagem: texto(d, 'embalagem'),
    };
    if (f) {
      await api('PUT', `/filamentos/${f.id}`, dados);
      avisar(`${nomeFilamento(dados)} ${numeroRolo(f.id)} atualizado.`);
    } else {
      let localId = Number(escolhido);
      if (localNovo) {
        const novo = dadosLocal(d);
        const chave = JSON.stringify(novo);
        if (criado.current?.chave !== chave) {
          criado.current = { chave, id: (await api<{ id: number }>('POST', '/locais', novo)).id };
        }
        localId = criado.current.id;
      }
      const novo = await api<{ id: number }>('POST', '/filamentos', { ...dados, localId, posicao: texto(d, 'posicao') });
      avisar(`${nomeFilamento(dados)} cadastrado como ${numeroRolo(novo.id)}.`);
    }
    await aoSalvar();
  }

  return (
    <Dialogo titulo={f ? 'Editar filamento' : modelo ? 'Copiar filamento' : 'Novo filamento'} botao="Salvar" aoEnviar={salvar} aoFechar={aoFechar}>
      <div className="grade">
        <CampoMaterial material={base?.material} />
        <CampoMarca marca={base?.marca} />
        <CampoCorPrincipal filamento={base} />
        <div className="par inteira">
          <Campo rotulo="Quantidade (kg)">
            <input
              name="quantidade"
              type="number"
              inputMode="decimal"
              step="0.001"
              min="0.001"
              max="1000"
              defaultValue={base ? base.quantidadeG / 1000 : 1}
              required
            />
          </Campo>
          <Campo rotulo="Preço pago (R$)">
            <input
              name="preco"
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0"
              max="1000000"
              defaultValue={base && base.precoCentavos / 100}
              required
            />
          </Campo>
        </div>
        <Campo rotulo="Data da compra">
          <input name="data" type="date" max={hoje()} defaultValue={f?.dataCompra ?? hoje()} required />
        </Campo>
        <Campo rotulo="Onde foi comprado">
          <input name="loja" list={idLojas} defaultValue={base?.loja} maxLength={80} autoComplete="off" required />
          <datalist id={idLojas}>
            {lojas.map((l) => (
              <option key={l} value={l} />
            ))}
          </datalist>
        </Campo>
        {!f && !semLocais && (
          <Campo rotulo="Onde está armazenado">
            <select value={escolhido} onChange={(e) => setLocal(e.target.value)} required>
              <option value="" disabled>
                Escolha
              </option>
              {locais?.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.caminho}
                </option>
              ))}
              <option value="novo">Cadastrar novo local</option>
            </select>
          </Campo>
        )}
        {!f && escolhido && !localNovo && (
          <CampoPosicao
            key={escolhido}
            local={locais?.find((l) => String(l.id) === escolhido)}
            filamentos={todos}
            valor={
              String(destino?.localId) === escolhido
                ? destino?.posicao
                : String(modelo?.localId) === escolhido
                  ? modelo?.posicao
                  : ''
            }
          />
        )}
      </div>
      {!f && localNovo && (
        <fieldset>
          <legend>Onde está armazenado</legend>
          <CamposLocal locais={todosLocais} comArmario={false} aoMudarGrade={(campo, valor) => setGrade((g) => ({ ...g, [campo]: valor }))} />
          {gradePronta && <CampoPosicao key={`${grade.linhas}x${grade.colunas}`} local={grade} />}
        </fieldset>
      )}
      <details
        className="mais-detalhes"
        open={Boolean(base && (base.variacao || base.cor2 || base.embalagem))}
        // Um campo obrigatório escondido impediria salvar sem mostrar o motivo.
        onInvalidCapture={(e) => {
          e.currentTarget.open = true;
        }}
      >
        <summary>Mais detalhes: tipo, embalagem e segunda cor</summary>
        <div className="grade">
          <CampoTipo variacao={base?.variacao} />
          <Campo rotulo="Embalagem">
            <select name="embalagem" defaultValue={base?.embalagem ?? ''}>
              <option value="">Não informada</option>
              {(!f || ehNovo(f)) && <option value="caixa">{EMBALAGENS.caixa}</option>}
              <option value="saco">{EMBALAGENS.saco}</option>
            </select>
          </Campo>
          <CampoSegundaCor filamento={base} />
        </div>
      </details>
      {modelo && <p className="nota">Será criado um rolo novo e cheio, com a data de hoje. Confira o preço e o local antes de salvar.</p>}
      {f && <p className="nota">Para mudar o local ou a posição, use Mover. Assim a troca fica no histórico.</p>}
    </Dialogo>
  );
}
