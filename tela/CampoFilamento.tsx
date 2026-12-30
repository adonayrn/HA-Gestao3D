import { type Filamento, gramasTexto, nomeFilamento, numeroRolo, onde } from './api.ts';
import { Campo } from './ui.tsx';

/** Tudo o que diferencia dois rolos iguais. */
export const descreverRolo = (f: Filamento) =>
  [nomeFilamento(f), numeroRolo(f.id), f.marca, gramasTexto(f.saldoG), onde(f.localNome, f.posicao)].filter(Boolean).join(' · ');

interface Props {
  filamentos: Filamento[];
  valor?: number;
  aoMudar: (id?: number) => void;
  /** Texto da opção vazia. */
  vazio?: string;
  obrigatorio?: boolean;
  /** Impede escolher rolo sem saldo. */
  soComSaldo?: boolean;
  rotulo?: string;
  /** Rolos já escolhidos em outro campo. */
  usados?: number[];
}

/** Lista de rolos. Os esgotados ficam no fim. */
export function CampoFilamento({ filamentos, valor, aoMudar, vazio = 'Escolha o filamento', obrigatorio, soComSaldo, rotulo = 'Filamento', usados }: Props) {
  const opcoes = (itens: Filamento[], desligar = false) =>
    itens.map((f) => (
      <option key={f.id} value={f.id} disabled={desligar || usados?.includes(f.id)}>
        {descreverRolo(f)}
      </option>
    ));
  const esgotados = filamentos.filter((f) => f.saldoG === 0);
  return (
    <Campo rotulo={rotulo}>
      <select value={valor ?? ''} onChange={(e) => aoMudar(Number(e.target.value) || undefined)} required={obrigatorio}>
        <option value="" disabled={obrigatorio}>
          {vazio}
        </option>
        {opcoes(filamentos.filter((f) => f.saldoG > 0))}
        {esgotados.length > 0 && <optgroup label="Esgotados">{opcoes(esgotados, soComSaldo)}</optgroup>}
      </select>
    </Campo>
  );
}
