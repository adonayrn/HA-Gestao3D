import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PENDENCIAS_MAX } from '../../compartilhado/nomes.ts';
import type { Pendencia } from '../../compartilhado/respostas.ts';
import { auditar, type Banco, ErroNegocio, transacao } from '../banco.ts';
import { type Autor, lancar } from '../estoque.ts';
import { arredondar } from './espacos.ts';
import type { FilamentoPrevisto, Leitura } from './tipos.ts';

export interface Impressao {
  id: number;
  impressoraId: number;
  chave: string;
  serie: string;
  nome: string;
  situacao: 'andamento' | 'pendente' | 'registrada' | 'descartada';
  resultado: '' | Resultado;
  inicioEm: string;
  fimEm: string | null;
  progressoInicial: number;
  progresso: number;
  tempoMin: number | null;
  desde: number;
  rolos: { espaco: number; filamentoId: number }[];
  filamentos: FilamentoPrevisto[];
  /** Filamentos que saíram da soma sem consumo. */
  ignorados: number[];
}
export type Resultado = 'concluida' | 'interrompida' | 'incerto';

const SELECAO = `SELECT id, impressora_id AS impressoraId, chave, serie, nome, situacao, resultado, inicio_em AS inicioEm, fim_em AS fimEm,
  progresso_inicial AS progressoInicial, progresso, tempo_min AS tempoMin, desde, rolos, filamentos, ignorados FROM impressao`;
/** Os três JSON são gravados só por este arquivo. */
const ler = (l: Record<string, unknown>) =>
  ({
    ...l,
    rolos: JSON.parse(l.rolos as string),
    filamentos: JSON.parse(l.filamentos as string),
    ignorados: JSON.parse(l.ignorados as string),
  }) as Impressao;

export function obterImpressao(db: Banco, id: number) {
  const l = db.prepare(`${SELECAO} WHERE id = ?`).get(id);
  return l && ler(l);
}
export function emAndamento(db: Banco, impressoraId: number) {
  const l = db.prepare(`${SELECAO} WHERE impressora_id = ? AND situacao = 'andamento'`).get(impressoraId);
  return l && ler(l);
}

// ---------- Acompanhamento ----------
// Toda mudança de situação confere a de antes: se outro caminho já tratou, não faz nada.

const COM_ID = 'id:';
export const idDaChave = (chave: string) => (chave.startsWith(COM_ID) ? chave.slice(COM_ID.length) : '');
/** Progresso que pode voltar entre duas leituras da mesma impressão. */
const RECUO = 2;

/** `retomando`: a conexão acabou de começar, e outra impressão de mesmo nome pode ter tomado o lugar. */
export function mesma(i: Impressao, serie: string, l: Leitura, retomando: boolean) {
  if (i.serie !== serie) return false;
  const guardado = idDaChave(i.chave);
  if (guardado && l.subtaskId) return guardado === l.subtaskId;
  return i.nome === l.nome && (!retomando || (l.progresso ?? 0) >= i.progresso - RECUO);
}

const encerrarLinha = (db: Banco, id: number, resultado: Resultado, fimEm: string) =>
  db
    .prepare(
      `UPDATE impressao SET situacao = 'pendente', resultado = :resultado, fim_em = :fimEm,
              progresso = CASE WHEN :resultado = 'concluida' THEN 100 ELSE progresso END
       WHERE id = :id AND situacao = 'andamento'`,
    )
    .run({ id, resultado, fimEm });

export const encerrar = (db: Banco, id: number, resultado: Resultado, fimEm: string) =>
  transacao(db, () => void encerrarLinha(db, id, resultado, fimEm));

/** Começa a acompanhar. `anterior`: impressão aberta que deu lugar a esta. Nulo se esta já foi tratada antes ou se há pendências demais. */
export function abrir(db: Banco, n: { impressoraId: number; serie: string; leitura: Leitura; agora: string; anterior?: number }) {
  return transacao(db, () => {
    if (n.anterior) encerrarLinha(db, n.anterior, 'incerto', n.agora);
    const { nome, subtaskId } = n.leitura;
    const progresso = n.leitura.progresso ?? 0;
    const chave = subtaskId ? COM_ID + subtaskId : `s:${randomUUID()}`;
    const antiga = db.prepare('SELECT id FROM impressao WHERE impressora_id = ? AND chave = ?').get(n.impressoraId, chave);
    if (antiga) {
      // Só volta a andar a que foi dada como encerrada sem certeza e ainda não teve consumo.
      const { changes } = db
        .prepare(
          `UPDATE impressao SET situacao = 'andamento', resultado = '', fim_em = NULL, progresso = ?
           WHERE id = ? AND serie = ? AND situacao = 'pendente' AND resultado = 'incerto' AND ignorados = '[]'
             AND NOT EXISTS (SELECT 1 FROM impressao_consumo c WHERE c.impressao_id = impressao.id)`,
        )
        .run(progresso, antiga.id as number, n.serie);
      return changes ? (antiga.id as number) : null;
    }
    const { total } = db
      .prepare("SELECT COUNT(*) AS total FROM impressao WHERE impressora_id = ? AND situacao = 'pendente'")
      .get(n.impressoraId) as { total: number };
    if (total >= PENDENCIAS_MAX) return null;
    const { ultima } = db.prepare('SELECT COALESCE(MAX(id), 0) AS ultima FROM movimentacao').get() as { ultima: number };
    const rolos = db
      .prepare('SELECT espaco, filamento_id AS filamentoId FROM rolo_impressora WHERE impressora_id = ? ORDER BY espaco')
      .all(n.impressoraId);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO impressao (impressora_id, chave, serie, nome, situacao, inicio_em, progresso_inicial, progresso, desde, rolos)
         VALUES (?, ?, ?, ?, 'andamento', ?, ?, ?, ?, ?)`,
      )
      .run(n.impressoraId, chave, n.serie, nome, n.agora, progresso <= RECUO ? 0 : progresso, progresso, ultima, JSON.stringify(rolos));
    return Number(lastInsertRowid);
  });
}

/** Guarda o progresso e, se a identificação só chegou agora, passa a usá-la. */
export async function atualizar(db: Banco, i: Impressao, l: Leitura, ativa: boolean) {
  const progresso = ativa ? (l.progresso ?? i.progresso) : i.progresso;
  const chave = l.subtaskId ? COM_ID + l.subtaskId : i.chave;
  const trocarChave = chave !== i.chave && !db.prepare('SELECT 1 FROM impressao WHERE impressora_id = ? AND chave = ?').get(i.impressoraId, chave);
  if (progresso === i.progresso && !trocarChave) return;
  await transacao(db, () => {
    db.prepare("UPDATE impressao SET progresso = ? WHERE id = ? AND situacao = 'andamento'").run(progresso, i.id);
    if (trocarChave) db.prepare("UPDATE OR IGNORE impressao SET chave = ? WHERE id = ? AND situacao = 'andamento'").run(chave, i.id);
  });
}

export const guardarFilamentos = (db: Banco, id: number, filamentos: FilamentoPrevisto[], tempoMin: number | null) =>
  transacao(db, () => {
    db.prepare(
      `UPDATE impressao SET filamentos = ?, tempo_min = ?
       WHERE id = ? AND filamentos = '[]' AND situacao IN ('andamento', 'pendente')`,
    ).run(JSON.stringify(filamentos), tempoMin, id);
  });

// ---------- Consumo pendente ----------

interface Gasto {
  filamentoId: number;
  gramas: number;
}
/** Consumo de cada rolo desde o início da impressão, na impressora ou não, sem os estornados nem os de outras impressões. */
const registradosDe = (db: Banco, i: Impressao) =>
  db
    .prepare(
      `SELECT m.filamento_id AS filamentoId, SUM(-m.delta_g) AS gramas FROM movimentacao m
       WHERE m.tipo = 'consumo' AND m.id > :desde
         AND NOT EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id)
         AND NOT EXISTS (SELECT 1 FROM impressao_consumo c WHERE c.movimentacao_id = m.id AND c.impressao_id <> :impressao)
       GROUP BY m.filamento_id`,
    )
    .all({ desde: i.desde, impressao: i.id }) as unknown as Gasto[];

/** Consumo de cada rolo digitado à parte, sem impressão ligada nem estorno. */
const avulsosDe = (db: Banco, filamentoId: number, desde: number) =>
  db
    .prepare(
      `SELECT m.id, -m.delta_g AS gramas FROM movimentacao m
       WHERE m.filamento_id = ? AND m.tipo = 'consumo' AND m.id > ?
         AND NOT EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id)
         AND NOT EXISTS (SELECT 1 FROM impressao_consumo c WHERE c.movimentacao_id = m.id)
       ORDER BY m.id`,
    )
    .all(filamentoId, desde) as unknown as { id: number; gramas: number }[];

/** Consumos desta impressão que continuam valendo, e quais filamentos já não esperam confirmação. */
function gravadosDe(db: Banco, i: Impressao) {
  const linhas = db
    .prepare(
      `SELECT m.filamento_id AS filamentoId, -m.delta_g AS gramas, c.indices,
              EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id) AS estornado
       FROM impressao_consumo c JOIN movimentacao m ON m.id = c.movimentacao_id WHERE c.impressao_id = ? ORDER BY m.id`,
    )
    .all(i.id) as unknown as (Gasto & { indices: string; estornado: number })[];
  const validos = linhas.filter((l) => !l.estornado);
  const soma = new Map<number, number>();
  for (const l of validos) soma.set(l.filamentoId, (soma.get(l.filamentoId) ?? 0) + l.gramas);
  return {
    gravados: [...soma].map(([filamentoId, gramas]): Gasto => ({ filamentoId, gramas })),
    cobertos: new Set([...i.ignorados, ...validos.flatMap((l) => JSON.parse(l.indices) as number[])]),
    reaberta: linhas.length > 0,
  };
}

const nomeDe = (i: Pick<Impressao, 'nome'>) => i.nome || 'Impressão sem nome';

export function listarPendentes(db: Banco, lendoPeso: (impressaoId: number) => boolean): Pendencia[] {
  const impressoras = new Map(
    db.prepare('SELECT id, nome, ams FROM impressora').all().map((i) => [i.id as number, i as { nome: string; ams: number }]),
  );
  // Consumo digitado à parte já saiu do estoque: é descontado da sugestão, uma vez só, da impressão mais antiga para a mais nova.
  const descontados = new Map<number, number>();
  const descontar = (filamentoId: number, desde: number, usado: number) => {
    let falta = usado;
    for (const m of avulsosDe(db, filamentoId, desde)) {
      const parte = Math.min(falta, m.gramas - (descontados.get(m.id) ?? 0));
      descontados.set(m.id, (descontados.get(m.id) ?? 0) + parte);
      falta -= parte;
    }
    return falta;
  };
  return db
    .prepare(`${SELECAO} WHERE situacao = 'pendente' ORDER BY id`)
    .all()
    .map((linha) => {
      const i = ler(linha);
      const impressora = impressoras.get(i.impressoraId)!;
      const { gravados, cobertos, reaberta } = gravadosDe(db, i);
      const registrados = registradosDe(db, i);
      const noEspaco = (espaco: number | null) => {
        if (espaco === null) return null;
        const inicial = i.rolos.find((r) => r.espaco === espaco)?.filamentoId;
        if (inicial) return inicial;
        const atual = db.prepare('SELECT filamento_id AS id FROM rolo_impressora WHERE impressora_id = ? AND espaco = ?').get(i.impressoraId, espaco);
        return (atual?.id as number | undefined) ?? null;
      };
      // Sem AMS, a impressora tem um rolo só.
      const unico = impressora.ams === 0 && i.filamentos.length === 1;
      return {
        id: i.id,
        impressoraId: i.impressoraId,
        impressora: impressora.nome,
        nome: nomeDe(i),
        inicioEm: i.inicioEm,
        // A consulta só traz as pendentes, que já têm fim e resultado.
        fimEm: i.fimEm!,
        resultado: i.resultado as Resultado,
        progresso: i.progresso,
        progressoInicial: i.progressoInicial,
        tempoMin: i.tempoMin,
        lendoPeso: lendoPeso(i.id),
        reaberta,
        filamentos: i.filamentos
          .filter((f) => !cobertos.has(f.indice))
          .map(({ gramas: previstoG, ...f }) => {
            const filamentoId = noEspaco(unico ? 1 : f.espaco);
            const usado = i.resultado === 'concluida' ? previstoG : arredondar((previstoG * i.progresso) / 100);
            return { ...f, previstoG, sugeridoG: filamentoId === null ? usado : descontar(filamentoId, i.desde, usado), filamentoId };
          }),
        registrados,
        gravados,
      };
    });
}

const id = z.number().int().positive();
const semRepetir = (n: number[]) => new Set(n).size === n.length;
export const Registro = z.object({
  rolos: z
    .array(
      z.object({
        filamentoId: id,
        gramas: z
          .number('Informe quantos gramas foram usados.')
          .int('Informe os gramas sem casas decimais.')
          .min(1, 'O consumo precisa ser maior que zero.')
          .max(1_000_000),
        /** Consumo que a tela mostrava, para não descontar duas vezes. */
        registradoG: z.number().int().min(0),
        /** Filamentos da impressão que este rolo cobre. */
        indices: z.array(z.number().int().min(0).max(63)).max(64),
      }),
    )
    .min(1, 'Informe os gramas de pelo menos um rolo.')
    .max(16)
    .refine((r) => semRepetir(r.map((x) => x.filamentoId)), 'O mesmo rolo foi informado mais de uma vez.')
    .refine((r) => semRepetir(r.flatMap((x) => x.indices)), 'O mesmo filamento da impressão foi informado mais de uma vez.'),
});

function obterPendente(db: Banco, impressaoId: number) {
  const i = obterImpressao(db, impressaoId);
  if (!i) throw new ErroNegocio('Impressão não encontrada.', 404);
  if (i.situacao !== 'pendente') throw new ErroNegocio('Este consumo já foi registrado ou descartado. Atualize a página.', 409);
  return i;
}
const concluir = (db: Banco, impressaoId: number, situacao: 'registrada' | 'descartada') =>
  db.prepare("UPDATE impressao SET situacao = ? WHERE id = ? AND situacao = 'pendente'").run(situacao, impressaoId);

function lancarDaImpressao(db: Banco, autor: Autor, d: { impressaoId: number; nome: string; filamentoId: number; gramas: number; indices: number[] }) {
  const detalhe = `Impressão: ${d.nome}`.slice(0, 200);
  const { id } = lancar(db, autor, { filamentoId: d.filamentoId, tipo: 'consumo', delta: -d.gramas, detalhe });
  db.prepare('INSERT INTO impressao_consumo (movimentacao_id, impressao_id, indices) VALUES (?, ?, ?)').run(
    id,
    d.impressaoId,
    JSON.stringify(d.indices),
  );
  return id;
}

/** Grava todos os rolos ou nenhum. O rolo não precisa estar na impressora. */
export function registrar(db: Banco, autor: Autor, impressaoId: number, d: z.infer<typeof Registro>) {
  return transacao(db, () => {
    const i = obterPendente(db, impressaoId);
    const registrados = registradosDe(db, i);
    const ids = d.rolos.map((r) => {
      const atual = registrados.find((x) => x.filamentoId === r.filamentoId)?.gramas ?? 0;
      if (atual !== r.registradoG) {
        throw new ErroNegocio(
          `O consumo deste rolo mudou: já há ${atual} g registrados desde o início da impressão. Feche e abra a janela de novo.`,
          409,
        );
      }
      return lancarDaImpressao(db, autor, { impressaoId: i.id, nome: nomeDe(i), ...r });
    });
    concluir(db, i.id, 'registrada');
    return { ids };
  });
}

/** Encerra a pendência sem mexer no estoque. */
export function descartar(db: Banco, autor: Autor, impressaoId: number) {
  return transacao(db, () => {
    const i = obterPendente(db, impressaoId);
    concluir(db, i.id, 'descartada');
    const { nome } = db.prepare('SELECT nome FROM impressora WHERE id = ?').get(i.impressoraId) as { nome: string };
    auditar(db, autor.email, 'Descartou consumo', `${nome}: ${nomeDe(i)}`);
  });
}

// ---------- Uso somado do rolo que está na impressora ----------

/** Filamentos de uma impressão que saíram da soma sem consumo. */
export const Dispensado = z.object({ impressaoId: id, indices: z.array(z.number().int().min(0).max(63)).min(1).max(64) });

/**
 * Baixa, na retirada, o que as impressões somaram para o rolo: uma movimentação por impressão, da mais antiga para a mais nova.
 * Se a pessoa informou menos, falta para as últimas. `sobra`: o que ela informou além da soma. Chame sempre dentro de `transacao`.
 */
export function baixarUso(db: Banco, autor: Autor, d: { impressoraId: number; filamentoId: number; gramas: number; acumuladoG: number }) {
  const pendentes = () => listarPendentes(db, () => false).filter((p) => p.impressoraId === d.impressoraId);
  const usos = pendentes().flatMap((p) => {
    const dele = p.filamentos.filter((f) => f.filamentoId === d.filamentoId);
    if (!dele.length) return [];
    return [{ impressaoId: p.id, nome: p.nome, indices: dele.map((f) => f.indice), gramas: dele.reduce((s, f) => s + f.sugeridoG, 0) }];
  });
  const soma = usos.reduce((s, u) => s + u.gramas, 0);
  if (soma !== d.acumuladoG) {
    throw new ErroNegocio(`O uso deste rolo mudou: a impressora já somou ${soma} g. Feche e abra a janela de novo.`, 409);
  }
  let sobra = d.gramas;
  const ids: number[] = [];
  const dispensados: z.infer<typeof Dispensado>[] = [];
  for (const u of usos) {
    const gramas = Math.min(u.gramas, sobra);
    sobra -= gramas;
    if (gramas) {
      ids.push(lancarDaImpressao(db, autor, { ...u, gramas, filamentoId: d.filamentoId }));
    } else {
      const { ignorados } = obterImpressao(db, u.impressaoId)!;
      db.prepare('UPDATE impressao SET ignorados = ? WHERE id = ?').run(JSON.stringify([...ignorados, ...u.indices]), u.impressaoId);
      dispensados.push({ impressaoId: u.impressaoId, indices: u.indices });
    }
  }
  // A impressão só termina quando nenhum outro rolo dela espera a baixa.
  for (const p of pendentes()) {
    if (usos.some((u) => u.impressaoId === p.id) && p.filamentos.every((f) => f.sugeridoG === 0)) {
      concluir(db, p.id, p.gravados.length ? 'registrada' : 'descartada');
    }
  }
  return { ids, dispensados, sobra };
}

/** Ao desfazer a retirada: os filamentos dispensados voltam para a soma. Chame sempre dentro de `transacao`. */
export function voltarASomar(db: Banco, dispensados: z.infer<typeof Dispensado>[]) {
  for (const d of dispensados) {
    const i = obterImpressao(db, d.impressaoId);
    if (!i || !d.indices.every((n) => i.ignorados.includes(n))) {
      throw new ErroNegocio('Esta retirada já foi desfeita. Atualize a página.', 409);
    }
    db.prepare("UPDATE impressao SET ignorados = ?, situacao = 'pendente' WHERE id = ?").run(
      JSON.stringify(i.ignorados.filter((n) => !d.indices.includes(n))),
      i.id,
    );
  }
}
