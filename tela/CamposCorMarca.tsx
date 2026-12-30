import { useState } from 'react';
import type { Filamento } from './api.ts';
import { Campo, texto } from './ui.tsx';

const PALETA: [nome: string, hex: string][] = [
  ['Preto', '#1a1a1a'],
  ['Cinza', '#808080'],
  ['Prata', '#c0c0c0'],
  ['Branco', '#ffffff'],
  ['Natural', '#efe6d0'],
  ['Bege', '#d9b98c'],
  ['Marrom', '#6b4226'],
  ['Dourado', '#c9a227'],
  ['Amarelo', '#ffd500'],
  ['Laranja', '#ff7a00'],
  ['Vermelho', '#d81e1e'],
  ['Vinho', '#6d1026'],
  ['Rosa', '#ff7eb6'],
  ['Roxo', '#6a2fb5'],
  ['Azul-marinho', '#14285a'],
  ['Azul', '#1565d8'],
  ['Azul-claro', '#6ec3f4'],
  ['Turquesa', '#12b5a6'],
  ['Verde', '#1f9d3a'],
  ['Verde-limão', '#a4dd00'],
];

const MARCAS = [
  '3D Fila',
  '3D Lab',
  'Anycubic',
  'Bambu Lab',
  'Creality',
  'Elegoo',
  'eSUN',
  'GTMax3D',
  'National 3D',
  'Overture',
  'Polymaker',
  'Prusament',
  'Sunlu',
  'Voolt3D',
];

const MATERIAIS = ['PLA', 'PLA+', 'PETG', 'ABS', 'ASA', 'TPU', 'Nylon', 'PC', 'HIPS', 'PVA', 'PP'];

const TIPOS = [
  'Comum',
  'Alta velocidade',
  'Brilha no escuro',
  'Fibra de carbono',
  'Fibra de vidro',
  'Fosco',
  'Glitter',
  'Madeira',
  'Mármore',
  'Metálico',
  'Multicolorido',
  'Reciclado',
  'Silk',
  'Translúcido',
];
const OUTRA = 'outra';

const igual = (a: string, b: string) => a.trim().toLocaleLowerCase('pt-BR') === b.trim().toLocaleLowerCase('pt-BR');
const daPaleta = (nome: string) => PALETA.find(([n]) => igual(n, nome));

/** Tom salvo ou, em cadastros sem tom, o da paleta com o mesmo nome. */
export const tomDaCor = (cor: string, hex: string) => hex || daPaleta(cor)?.[1];

type Cores = Pick<Filamento, 'cor' | 'corHex' | 'cor2' | 'cor2Hex'>;

/** Círculo com a cor do filamento, dividido ao meio no dual color. */
export function Amostra({ cor, corHex, cor2, cor2Hex }: Cores) {
  const a = tomDaCor(cor, corHex);
  const b = cor2 ? tomDaCor(cor2, cor2Hex) : a;
  if (!a && !b) return null;
  const fundo = `linear-gradient(90deg, ${a ?? 'transparent'} 50%, ${b ?? 'transparent'} 50%)`;
  return <span className="amostra" style={{ backgroundImage: fundo }} aria-hidden="true" />;
}

export const CampoCorPrincipal = ({ filamento: f }: { filamento?: Cores }) => (
  <CampoCor titulo="Cor" campo="cor" cor={f?.cor} corHex={f?.corHex} />
);

export function CampoSegundaCor({ filamento: f }: { filamento?: Cores }) {
  const [duas, setDuas] = useState(Boolean(f?.cor2));
  return (
    <>
      <label className="opcao inteira">
        <input type="checkbox" checked={duas} onChange={(e) => setDuas(e.target.checked)} />
        <span>Duas cores (dual color)</span>
      </label>
      {duas && <CampoCor titulo="Segunda cor" campo="cor2" cor={f?.cor2} corHex={f?.cor2Hex} />}
    </>
  );
}

interface PropsCor {
  titulo: string;
  campo: 'cor' | 'cor2';
  cor?: string;
  corHex?: string;
}

function CampoCor({ titulo, campo, cor = '', corHex = '' }: PropsCor) {
  const [nome, setNome] = useState(cor);
  const [hex, setHex] = useState(tomDaCor(cor, corHex) ?? '');

  return (
    <fieldset className="cor">
      <legend>{titulo}</legend>
      <div className="paleta">
        {PALETA.map(([n, h]) => (
          <button
            key={n}
            type="button"
            aria-pressed={h === hex}
            onClick={() => {
              setNome(n);
              setHex(h);
            }}
          >
            <span style={{ backgroundColor: h }} />
            {n}
          </button>
        ))}
      </div>
      <div className="par">
        <Campo rotulo="Nome da cor">
          <input name={campo} value={nome} onChange={(e) => setNome(e.target.value)} maxLength={80} required />
        </Campo>
        <Campo rotulo="Outro tom">
          <input
            type="color"
            value={hex || '#808080'}
            onChange={(e) => {
              setHex(e.target.value);
              // O nome da paleta não descreve mais o tom escolhido.
              if (daPaleta(nome)) setNome('');
            }}
          />
        </Campo>
      </div>
      <input type="hidden" name={`${campo}Hex`} value={hex} />
    </fieldset>
  );
}

interface PropsLista {
  rotulo: string;
  nome: string;
  valor?: string;
  opcoes: string[];
  vazio: string;
  outra: string;
  qual: string;
  obrigatorio?: boolean;
}

/** Lista de opções comuns; a última abre um campo para digitar outro valor. */
function CampoLista({ rotulo, nome, valor = '', opcoes, vazio, outra, qual, obrigatorio }: PropsLista) {
  const conhecida = opcoes.find((o) => igual(o, valor));
  const [escolha, setEscolha] = useState(conhecida ?? (valor ? OUTRA : ''));

  return (
    <>
      <Campo rotulo={rotulo}>
        <select name={nome} value={escolha} onChange={(e) => setEscolha(e.target.value)} required={obrigatorio}>
          <option value="" disabled={obrigatorio}>
            {vazio}
          </option>
          {opcoes.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
          <option value={OUTRA}>{outra}</option>
        </select>
      </Campo>
      {escolha === OUTRA && (
        <Campo rotulo={qual}>
          <input name={`${nome}Outra`} defaultValue={conhecida ? '' : valor} maxLength={80} required />
        </Campo>
      )}
    </>
  );
}

export const CampoMaterial = ({ material }: { material?: string }) => (
  <CampoLista
    rotulo="Material"
    nome="material"
    valor={material}
    opcoes={MATERIAIS}
    vazio="Escolha"
    outra="Outro"
    qual="Qual material?"
    obrigatorio
  />
);

export const CampoMarca = ({ marca }: { marca?: string }) => (
  <CampoLista rotulo="Marca" nome="marca" valor={marca} opcoes={MARCAS} vazio="Não informada" outra="Outra" qual="Qual marca?" />
);

export const CampoTipo = ({ variacao }: { variacao?: string }) => (
  <CampoLista rotulo="Tipo" nome="variacao" valor={variacao} opcoes={TIPOS} vazio="Não informado" outra="Outro" qual="Qual tipo?" />
);

const daLista = (d: FormData, nome: string) => texto(d, d.get(nome) === OUTRA ? `${nome}Outra` : nome);

export const dadosListas = (d: FormData) => ({
  material: daLista(d, 'material'),
  variacao: daLista(d, 'variacao'),
  cor: texto(d, 'cor'),
  corHex: texto(d, 'corHex'),
  // Os campos da segunda cor só existem com "Duas cores" marcado.
  cor2: String(d.get('cor2') ?? '').trim(),
  cor2Hex: String(d.get('cor2Hex') ?? ''),
  marca: daLista(d, 'marca'),
});
