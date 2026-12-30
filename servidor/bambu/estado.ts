import { z } from 'zod';
import type { EspacoAms, Leitura, Situacao } from './tipos.ts';

/** Remove caracteres de controle e corta. O resultado é seguro para o banco e para comparar nomes. */
export const limpar = (t: string, maximo: number) =>
  t.slice(0, 2000).toWellFormed().replace(/\p{C}/gu, '').trim().slice(0, maximo).toWellFormed();
/** "RRGGBBAA", com ou sem "#", em "#rrggbb". Vazia se não for uma cor. */
export const corDe = (v: string) => (/^#?[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v) ? `#${v.replace('#', '').slice(0, 6).toLowerCase()}` : '');

// Cada campo é opcional: o que vier inválido some, sem derrubar os outros.
const inteiro = (max: number, min = 0) =>
  z.union([z.number(), z.string().regex(/^-?\d{1,9}$/).transform(Number)]).pipe(z.number().int().min(min).max(max));
const talvez = <S extends z.ZodType>(esquema: S) => esquema.optional().catch(undefined);
/** Lista em que um item inválido é ignorado. */
const lista = <S extends z.ZodType>(item: S) =>
  z.array(z.unknown()).transform((itens) =>
    itens.slice(0, 64).flatMap((i) => {
      const lido = item.safeParse(i);
      return lido.success ? [lido.data] : [];
    }),
  );

const Bandeja = z.object({
  id: inteiro(3),
  tray_type: talvez(z.string().transform((t) => limpar(t, 40))),
  tray_color: talvez(z.string().transform(corDe)),
});
const BandejaLida = z.unknown().transform((v, ctx) => {
  const lida = Bandeja.safeParse(v);
  if (!lida.success) {
    ctx.addIssue({ code: 'custom', message: 'Bandeja inválida.' });
    return z.NEVER;
  }
  // Só com o número, a bandeja está vazia: o material de antes não vale mais.
  return Object.keys(v as object).length === 1 ? { ...lida.data, tray_type: '', tray_color: '' } : lida.data;
});
const Unidade = z.object({ id: inteiro(7), tray: talvez(lista(BandejaLida)) });
const Campos = z.object({
  gcode_state: talvez(z.string().max(30)),
  subtask_name: talvez(z.string().transform((t) => limpar(t, 120))),
  /** "0" e vazio querem dizer "sem identificação". */
  subtask_id: talvez(
    z
      .union([z.string(), z.number().int().min(0).transform(String)])
      .pipe(z.string().regex(/^\d{0,30}$/))
      .transform((t) => (/^0*$/.test(t) ? '' : t)),
  ),
  mc_percent: talvez(inteiro(100)),
  mc_remaining_time: talvez(inteiro(100_000)),
  layer_num: talvez(inteiro(100_000)),
  total_layer_num: talvez(inteiro(100_000)),
  gcode_file: talvez(z.string().max(1000)),
  ams_mapping: talvez(z.array(z.number().int().min(-1).max(255)).max(64)),
  ams: talvez(z.object({ ams: talvez(lista(Unidade)), tray_now: talvez(inteiro(255)) })),
});
const Mensagem = z.object({ print: Campos });

/** Campos conhecidos e já validados. O que a impressora manda além disso é descartado antes de juntar. */
export type Bruto = z.output<typeof Campos>;

/** Nulo se a mensagem não traz o estado. */
export function lerMensagem(json: unknown): Bruto | null {
  const lida = Mensagem.safeParse(json);
  return lida.success ? lida.data.print : null;
}

function semVazios<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}
function juntarPorId<T extends { id: number }>(antes: T[], novos: T[], combinar: (a: T, b: T) => T) {
  const r = new Map(antes.map((x) => [x.id, x]));
  for (const x of novos) {
    const a = r.get(x.id);
    r.set(x.id, a ? combinar(a, x) : x);
  }
  return [...r.values()];
}

/** As mensagens trazem só o que mudou. */
export function juntar(antes: Bruto, novo: Bruto): Bruto {
  const r: Bruto = { ...antes, ...semVazios(novo) };
  if (antes.ams && novo.ams) {
    r.ams = {
      ...antes.ams,
      ...semVazios(novo.ams),
      ams: juntarPorId(antes.ams.ams ?? [], novo.ams.ams ?? [], (a, b) => ({
        id: a.id,
        tray: juntarPorId(a.tray ?? [], b.tray ?? [], (x, y) => ({ ...x, ...semVazios(y) })),
      })),
    };
  }
  // Progresso e relação de espaços que sobraram da impressão anterior não valem para a próxima.
  if (r.gcode_state === 'PREPARE') r.mc_percent = 0;
  if (['FINISH', 'FAILED', 'IDLE'].includes(r.gcode_state ?? '') && !novo.ams_mapping) delete r.ams_mapping;
  return r;
}

export const completo = (b: Bruto) => b.gcode_state !== undefined && b.subtask_name !== undefined && b.mc_percent !== undefined;

const SITUACOES: Partial<Record<string, Situacao>> = {
  PREPARE: 'preparando',
  RUNNING: 'imprimindo',
  PAUSE: 'pausada',
  FINISH: 'concluida',
  FAILED: 'interrompida',
  IDLE: 'parada',
};
const ESPACOS_MAX = 16;

export function normalizar(b: Bruto): Leitura {
  const situacao = (Object.hasOwn(SITUACOES, b.gcode_state ?? '') && SITUACOES[b.gcode_state!]) || 'desconhecida';
  const ams = (b.ams?.ams ?? [])
    .flatMap((u) =>
      // A impressora conta a partir de 0.
      (u.tray ?? []).map((t): EspacoAms => ({ espaco: u.id * 4 + t.id + 1, material: t.tray_type ?? '', corHex: t.tray_color ?? '' })),
    )
    .filter((e) => e.espaco <= ESPACOS_MAX)
    .sort((x, y) => x.espaco - y.espaco);
  const agora = b.ams?.tray_now;
  const placa = /plate_(\d{1,3})\.gcode/.exec(b.gcode_file ?? '')?.[1];
  return {
    situacao,
    nome: b.subtask_name ?? '',
    progresso: situacao === 'preparando' ? 0 : (b.mc_percent ?? null),
    camada: b.layer_num ?? null,
    camadas: b.total_layer_num ?? null,
    restanteMin: b.mc_remaining_time ?? null,
    emUso: agora === undefined ? null : agora < ESPACOS_MAX ? agora + 1 : agora === 254 ? 'externo' : null,
    ams,
    subtaskId: b.subtask_id ?? '',
    placa: placa ? Number(placa) : null,
    mapa: b.ams_mapping ?? null,
  };
}
