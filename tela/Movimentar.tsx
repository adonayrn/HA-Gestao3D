import { useState } from 'react';
import { api, type Filamento, gramasTexto, type Lancado, type Local, locaisDeRolo, nomeFilamento, numeroRolo, onde, useDados } from './api.ts';
import { avisar } from './avisos.tsx';
import { CampoFilamento, descreverRolo } from './CampoFilamento.tsx';
import { CampoPosicao } from './CamposLocal.tsx';
import { CampoPeca } from './Pecas.tsx';
import { Campo, Dialogo, numero, texto } from './ui.tsx';

export type TipoMovimentar = 'consumo' | 'transferencia' | 'ajuste';
const TITULOS: Record<TipoMovimentar, string> = {
  consumo: 'Registrar consumo',
  transferencia: 'Mover filamento',
  ajuste: 'Ajustar saldo',
};

interface Props {
  filamentos: Filamento[];
  /** Rolo e ação já escolhidos em outra tela. Sem eles, a janela pergunta. */
  inicial?: { filamento: Filamento; tipo: TipoMovimentar };
  aoFechar: () => void;
  aoSalvar: () => unknown;
}

export function Movimentar({ filamentos, inicial, aoFechar, aoSalvar }: Props) {
  const { dados = [] } = useDados<Local[]>('/locais');
  const locais = locaisDeRolo(dados);
  const [tipo, setTipo] = useState<TipoMovimentar>(inicial?.tipo ?? 'consumo');
  const [id, setId] = useState(inicial?.filamento.id);
  const [quantidade, setQuantidade] = useState('');
  // Última quantidade preenchida pela peça: só ela é trocada, nunca a digitada.
  const [sugerida, setSugerida] = useState(quantidade);
  const filamento = filamentos.find((f) => f.id === id);
  const [escolhido, setEscolhido] = useState<number>();
  // O rolo pode estar em um armário que ganhou divisões: nesse caso, pede uma delas.
  const destino = escolhido ?? locais.find((l) => l.id === filamento?.localId)?.id;
  const resta = filamento && quantidade ? filamento.saldoG - Number(quantidade) : undefined;

  async function registrar(d: FormData) {
    const f = filamento!;
    const rolo = `${nomeFilamento(f)} ${numeroRolo(f.id)}`;
    const gravar = (corpo: object) =>
      api<Lancado>('POST', '/movimentacoes', { tipo, filamentoId: f.id, detalhe: texto(d, 'detalhe'), ...corpo });
    if (tipo === 'consumo') {
      const gramas = numero(d, 'quantidade');
      const r = await gravar({ gramas });
      avisar(`${gramasTexto(gramas)} retirados de ${rolo}. Restam ${gramasTexto(r.saldoG)}.`, r.id);
    } else if (tipo === 'ajuste') {
      const r = await gravar({ saldoG: numero(d, 'saldo') });
      avisar(`Saldo de ${rolo} ajustado para ${gramasTexto(r.saldoG)}.`, r.id);
    } else {
      const destinoId = numero(d, 'destino');
      const posicao = texto(d, 'posicao');
      const r = await gravar({ destinoId, posicao });
      avisar(`${rolo} está em ${onde(locais.find((l) => l.id === destinoId)?.caminho ?? '', posicao)}.`, r.id);
    }
    await aoSalvar();
  }

  return (
    <Dialogo titulo={inicial ? TITULOS[tipo] : 'Registrar movimentação'} botao={inicial ? TITULOS[tipo] : 'Registrar'} aoFechar={aoFechar} aoEnviar={registrar}>
      {inicial ? (
        <p className="trajeto">{filamento && descreverRolo(filamento)}</p>
      ) : (
        <>
          <CampoFilamento
            filamentos={filamentos}
            valor={id}
            obrigatorio
            soComSaldo={tipo === 'consumo'}
            aoMudar={(novo) => {
              setId(novo);
              setEscolhido(undefined);
            }}
          />
          <Campo rotulo="Tipo">
            <select value={tipo} onChange={(e) => setTipo(e.target.value as TipoMovimentar)}>
              <option value="consumo">Consumo</option>
              <option value="transferencia">Mudança de local ou posição</option>
              <option value="ajuste">Ajuste de saldo</option>
            </select>
          </Campo>
        </>
      )}
      {tipo === 'consumo' && (
        <>
          <CampoPeca
            aoEscolher={(p) => {
              const nova = p?.pesoG ? String(p.pesoG) : '';
              if (!quantidade || quantidade === sugerida) setQuantidade(nova);
              setSugerida(nova);
            }}
          />
          <Campo rotulo="Quantidade usada (g)" dica={resta === undefined || resta < 0 ? undefined : `Vão restar ${gramasTexto(resta)} no rolo.`}>
            <input
              name="quantidade"
              type="number"
              inputMode="numeric"
              step="1"
              min="1"
              value={quantidade}
              onChange={(e) => setQuantidade(e.target.value)}
              required
            />
          </Campo>
          {filamento && resta !== undefined && resta < 0 && (
            <p className="aviso">Este rolo tem só {gramasTexto(filamento.saldoG)}.</p>
          )}
        </>
      )}
      {tipo === 'ajuste' && (
        <Campo rotulo="Saldo real, sem o carretel (g)" dica={filamento && `Saldo atual: ${gramasTexto(filamento.saldoG)}.`}>
          <input name="saldo" type="number" inputMode="numeric" step="1" min="0" required />
        </Campo>
      )}
      {tipo === 'transferencia' && filamento && (
        <>
          <Campo rotulo="Local">
            <select name="destino" required value={destino ?? ''} onChange={(e) => setEscolhido(Number(e.target.value))}>
              <option value="" disabled>
                Escolha
              </option>
              {locais.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.caminho}
                  {l.id === filamento.localId && ' (atual)'}
                </option>
              ))}
            </select>
          </Campo>
          {/* A chave recria o campo: em outro local, a posição antiga não vale. */}
          {destino && (
            <CampoPosicao
              key={`${id}-${destino}`}
              local={locais.find((l) => l.id === destino)}
              filamentos={filamentos}
              proprio={id}
              valor={destino === filamento.localId ? filamento.posicao : ''}
            />
          )}
        </>
      )}
      {tipo !== 'consumo' && (
        <Campo rotulo={tipo === 'ajuste' ? 'Motivo' : 'Observação (opcional)'}>
          <input name="detalhe" maxLength={200} minLength={tipo === 'ajuste' ? 3 : undefined} required={tipo === 'ajuste'} />
        </Campo>
      )}
    </Dialogo>
  );
}
