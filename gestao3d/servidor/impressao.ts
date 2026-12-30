import { z } from 'zod';
import { PENDENCIAS_MAX } from '../compartilhado/nomes.ts';
import { baixarUso, Dispensado, voltarASomar } from './bambu/impressoes.ts';
import { type Banco, ErroNegocio, transacao } from './banco.ts';
import { obterImpressora, REGISTRADO } from './calculos.ts';
import { type Autor, Destino, gravarEstorno, guardar, lancar, obterFilamento } from './estoque.ts';

const id = z.number().int().positive();
const gramas = z.number('Informe quantos gramas foram usados.').int('Informe os gramas sem casas decimais.').max(1_000_000);

/** Consumo que a tela mostrava. Se outra pessoa registrou mais, a gravação é recusada para não descontar duas vezes. */
const registradoG = z.number().int().optional();

/** Rolo que sai da impressora. Com 0 g, sai sem registrar consumo. Sem destino, volta ao lugar de antes. */
export const Retirada = z.object({
  filamentoId: id,
  gramas: gramas.min(0, 'O consumo não pode ser negativo.'),
  registradoG,
  /** Soma das impressões que a tela mostrava, já dentro de `gramas`. Sem ela, as impressões continuam pendentes. */
  acumuladoG: z.number().int().min(0).optional(),
  destino: Destino.optional(),
});
export const Montagem = z.object({
  filamentoId: id,
  espaco: id,
  /** Rolo que está no espaço e dá lugar ao novo. */
  sai: Retirada.optional(),
  /** Ao desfazer uma retirada: os consumos e os usos dispensados que voltam, e o início da conta do que já foi registrado. */
  estornar: z.array(id).max(PENDENCIAS_MAX + 1).default([]),
  dispensados: z.array(Dispensado).max(PENDENCIAS_MAX).default([]),
  desde: z.number().int().min(0).optional(),
});
export const Impressao = z.object({
  detalhe: z.string().trim().max(200).default(''),
  rolos: z
    .array(z.object({ filamentoId: id, gramas: gramas.min(1, 'O consumo precisa ser maior que zero.'), registradoG }))
    .min(1, 'Informe os gramas de pelo menos um rolo.')
    .max(16)
    .refine((r) => new Set(r.map((x) => x.filamentoId)).size === r.length, 'O mesmo rolo foi informado mais de uma vez.'),
});

interface Montado {
  filamentoId: number;
  impressoraId: number;
  espaco: number;
  desde: number;
}
const COLUNAS = 'filamento_id AS filamentoId, impressora_id AS impressoraId, espaco, desde';

function obterMontado(db: Banco, impressoraId: number, r: { filamentoId: number; registradoG?: number }) {
  const m = db
    .prepare(`SELECT ${COLUNAS}, ${REGISTRADO} AS registradoG FROM rolo_impressora r WHERE filamento_id = ? AND impressora_id = ?`)
    .get(r.filamentoId, impressoraId);
  if (!m) throw new ErroNegocio('Este rolo não está mais nesta impressora. Atualize a página.', 409);
  if (r.registradoG !== undefined && r.registradoG !== m.registradoG) {
    throw new ErroNegocio(`O consumo deste rolo mudou: já há ${m.registradoG} g registrados. Confira e tente de novo.`, 409);
  }
  return m as unknown as Montado;
}

const desmontar = (db: Banco, filamentoId: number) => db.prepare('DELETE FROM rolo_impressora WHERE filamento_id = ?').run(filamentoId);
const encaixar = (db: Banco, m: Montado) =>
  db
    .prepare('INSERT INTO rolo_impressora (filamento_id, impressora_id, espaco, desde) VALUES (?, ?, ?, ?)')
    .run(m.filamentoId, m.impressoraId, m.espaco, m.desde);

/** Depois de retirar, chame `guardar`: na troca, só quando o outro rolo já deixou o lugar dele. */
function retirar(db: Banco, autor: Autor, impressora: { id: number; nome: string }, r: z.infer<typeof Retirada>) {
  const { espaco, desde } = obterMontado(db, impressora.id, r);
  const { ids, dispensados, sobra } =
    r.acumuladoG === undefined
      ? { ids: [], dispensados: [], sobra: r.gramas }
      : baixarUso(db, autor, { ...r, acumuladoG: r.acumuladoG, impressoraId: impressora.id });
  if (sobra) {
    ids.push(lancar(db, autor, { filamentoId: r.filamentoId, tipo: 'consumo', delta: -sobra, detalhe: `Ao tirar de ${impressora.nome}` }).id);
  }
  desmontar(db, r.filamentoId);
  return { ids, dispensados, saldoG: obterFilamento(db, r.filamentoId).saldoG, espaco, desde };
}

/** Coloca o rolo em um espaço da impressora. Enquanto está nela, o rolo não ocupa lugar no local. */
export function montarRolo(db: Banco, autor: Autor, impressoraId: number, d: z.infer<typeof Montagem>) {
  return transacao(db, () => {
    const impressora = obterImpressora(db, impressoraId);
    if (d.espaco > Math.max(1, impressora.ams)) throw new ErroNegocio(`${impressora.nome} não tem o espaço ${d.espaco}.`, 409);
    if (d.sai?.filamentoId === d.filamentoId) throw new ErroNegocio('O rolo que entra é o mesmo que sai.');
    const saida = d.sai ? retirar(db, autor, impressora, d.sai) : null;
    const doRolo = db.prepare('SELECT 1 FROM movimentacao WHERE id = ? AND filamento_id = ?');
    if (!d.estornar.every((m) => doRolo.get(m, d.filamentoId))) {
      throw new ErroNegocio('Movimentação não encontrada para este rolo.', 404);
    }
    /** Com o rolo que entra já na impressora: o que sai pode ficar com o lugar dele. */
    const concluir = () => {
      for (const m of d.estornar) gravarEstorno(db, autor, m);
      voltarASomar(db, d.dispensados);
      return { saida: saida && { ...saida, lugar: guardar(db, autor, d.sai!.filamentoId, d.sai!.destino) } };
    };
    const f = obterFilamento(db, d.filamentoId);
    const buscar = (onde: string, ...valores: number[]) =>
      db.prepare(`SELECT ${COLUNAS} FROM rolo_impressora WHERE ${onde}`).get(...valores) as unknown as Montado | undefined;
    const atual = buscar('filamento_id = ?', f.id);
    const ocupante = buscar('impressora_id = ? AND espaco = ?', impressoraId, d.espaco);
    if (atual && atual.impressoraId !== impressoraId) {
      throw new ErroNegocio(`Este rolo está em ${obterImpressora(db, atual.impressoraId).nome}. Tire de lá antes.`, 409);
    }
    if (atual) {
      // Já está nesta impressora: só muda de espaço, trocando com quem estiver lá.
      desmontar(db, f.id);
      if (ocupante && ocupante.filamentoId !== f.id) {
        desmontar(db, ocupante.filamentoId);
        encaixar(db, { ...ocupante, espaco: atual.espaco });
      }
      encaixar(db, { ...atual, espaco: d.espaco });
      return concluir();
    }
    if (ocupante) throw new ErroNegocio('Já há um rolo neste espaço da impressora. Atualize a página.', 409);
    const { ultima } = db.prepare('SELECT COALESCE(MAX(id), 0) AS ultima FROM movimentacao').get() as { ultima: number };
    encaixar(db, { filamentoId: f.id, impressoraId, espaco: d.espaco, desde: Math.min(d.desde ?? ultima, ultima) });
    const resposta = concluir();
    if (obterFilamento(db, f.id).saldoG === 0) throw new ErroNegocio('Este rolo está esgotado.', 409);
    return resposta;
  });
}

export function retirarRolo(db: Banco, autor: Autor, impressoraId: number, d: z.infer<typeof Retirada>) {
  return transacao(db, () => {
    const saida = retirar(db, autor, obterImpressora(db, impressoraId), d);
    return { ...saida, lugar: guardar(db, autor, d.filamentoId, d.destino) };
  });
}

/** Consumo de uma impressão, com um ou mais rolos: grava todos ou nenhum. Os rolos continuam na impressora. */
export function registrarImpressao(db: Banco, autor: Autor, impressoraId: number, d: z.infer<typeof Impressao>) {
  return transacao(db, () => {
    obterImpressora(db, impressoraId);
    const ids = d.rolos.map((r) => {
      obterMontado(db, impressoraId, r);
      return lancar(db, autor, { filamentoId: r.filamentoId, tipo: 'consumo', delta: -r.gramas, detalhe: d.detalhe }).id;
    });
    return { ids };
  });
}
