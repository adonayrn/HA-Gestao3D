import { z } from 'zod';
import { abrirZip } from '../../compartilhado/arquivo3d.ts';
import { corDe, limpar } from './estado.ts';
import type { PesoImpressao } from './tipos.ts';

const CONFIG_MAX = 2 * 1024 * 1024;
const PARTES_MAX = 64;
export const GRAMAS_MAX = 100_000;

const Filamento = z.object({
  id: z.coerce.number().int().min(1).max(PARTES_MAX),
  type: z.string().default('').transform((t) => limpar(t, 40)),
  color: z.string().default('').transform(corDe),
  used_g: z.coerce.number().min(0).max(GRAMAS_MAX),
});

// O arquivo não é confiável: nada de expressão que atravesse o texto inteiro, porque o custo poderia explodir.
/** Texto entre `inicio` e a próxima aspa. */
function entre(texto: string, inicio: string) {
  const i = texto.indexOf(inicio);
  if (i < 0) return undefined;
  const valor = texto.slice(i + inicio.length, i + inicio.length + 200);
  const fim = valor.indexOf('"');
  return fim < 0 ? undefined : valor.slice(0, fim);
}
const partes = (texto: string, marca: string) => texto.split(marca, PARTES_MAX + 1).slice(1);

const meta = (placa: string, chave: string) => Number(entre(placa, `key="${chave}" value="`) || NaN);

function lerPlaca(texto: string): PesoImpressao {
  const segundos = meta(texto, 'prediction');
  return {
    tempoMin: segundos >= 0 && segundos < 1e9 ? Math.round(segundos / 60) : null,
    filamentos: partes(texto, '<filament ').map((bruto) => {
      const trecho = bruto.slice(0, 1000);
      const fim = trecho.indexOf('>');
      const marca = ` ${fim < 0 ? '' : trecho.slice(0, fim)}`;
      const f = Filamento.parse(Object.fromEntries(['id', 'type', 'color', 'used_g'].map((n) => [n, entre(marca, ` ${n}="`)])));
      return { indice: f.id - 1, material: f.type, corHex: f.color, gramas: f.used_g };
    }),
  };
}

/** Peso previsto da placa. Sem saber qual é a placa, só responde se houver uma única: somar placas daria o peso errado. */
export async function lerFatiamento(arquivo: ArrayBuffer, placa: number | null): Promise<PesoImpressao | null> {
  const abrir = abrirZip(arquivo).get('Metadata/slice_info.config');
  if (!abrir) return null;
  const xml = new TextDecoder().decode(await abrir(CONFIG_MAX));
  const placas = partes(xml, '<plate>').map((p) => p.split('</plate>', 1)[0]!);
  const escolhida = placa === null ? (placas.length === 1 ? placas[0] : undefined) : placas.find((p) => meta(p, 'index') === placa);
  return escolhida === undefined ? null : lerPlaca(escolhida);
}
