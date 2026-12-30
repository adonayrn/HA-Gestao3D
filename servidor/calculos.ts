import { z } from 'zod';
import { calcularCusto, juntarFilamentos } from '../compartilhado/calculo.ts';
import { AMS_MAX, nomeFilamento } from '../compartilhado/nomes.ts';
import type { Calculo, Impressora, RoloMontado } from '../compartilhado/respostas.ts';
import { agora, auditar, type Banco, ErroNegocio, transacao } from './banco.ts';
import type { Autor } from './estoque.ts';

const id = z.number().int().positive();
const numero = (max: number) => z.number().min(0).max(max);

/** Valores padrão da impressora, em reais, watts e porcentagem. */
const Valores = z.object({
  potenciaW: numero(10_000),
  tarifaKwh: numero(1_000),
  desgasteHora: numero(10_000),
  maoDeObra: numero(1_000_000),
  perdasPct: numero(100),
  lucroPct: numero(10_000),
});

const AMS_INVALIDO = `Informe de 1 a ${AMS_MAX} filamentos no AMS.`;
export const DadosImpressora = z.object({
  nome: z.string().trim().min(1, 'Informe o nome da impressora.').max(80),
  modelo: z.string().trim().max(80).default(''),
  valores: Valores,
  /** Filamentos que o AMS comporta. Zero: sem AMS. Tela antiga não envia, e o valor continua o mesmo. */
  ams: z.number(AMS_INVALIDO).int(AMS_INVALIDO).min(0, AMS_INVALIDO).max(AMS_MAX, AMS_INVALIDO).optional(),
});

const ValoresCalculo = Valores.extend({
  precoKg: numero(1_000_000_000),
  pesoG: numero(1_000_000),
  horas: numero(100_000),
});
const Item = z.object({ filamentoId: id, gramas: numero(1_000_000), precoKg: numero(1_000_000_000) });
/** A tela antiga envia um filamento só, com peso e preço junto dos valores. */
function comLista(d: unknown) {
  if (!d || typeof d !== 'object' || 'filamentos' in d || !('filamentoId' in d)) return d;
  const { pesoG, precoKg } = ('valores' in d && d.valores ? d.valores : {}) as Record<string, unknown>;
  return { ...d, filamentos: [{ filamentoId: d.filamentoId, gramas: pesoG, precoKg }] };
}
export const NovoCalculo = z.preprocess(
  comLista,
  z.object({
    nome: z.string().trim().min(1, 'Informe o nome do cálculo.').max(80),
    impressoraId: id,
    filamentos: z
      .array(Item)
      .min(1, 'Escolha pelo menos um filamento.')
      .max(16, 'Um cálculo tem no máximo 16 filamentos.')
      .refine((itens) => new Set(itens.map((i) => i.filamentoId)).size === itens.length, 'O mesmo filamento foi informado mais de uma vez.'),
    valores: Valores.extend({ horas: ValoresCalculo.shape.horas }),
  }),
);

// ---------- Impressoras ----------

export function obterImpressora(db: Banco, impressoraId: number) {
  const linha = db.prepare('SELECT id, nome, ams FROM impressora WHERE id = ?').get(impressoraId);
  if (!linha) throw new ErroNegocio('Impressora não encontrada.', 404);
  return linha as { id: number; nome: string; ams: number };
}

function recusarRepetida(db: Banco, nome: string, exceto = 0) {
  if (db.prepare('SELECT 1 FROM impressora WHERE nome = ? COLLATE NOCASE AND id <> ?').get(nome, exceto)) {
    throw new ErroNegocio('Já existe uma impressora com esse nome.', 409);
  }
}

/** Consumo registrado desde que o rolo `r` entrou na impressora, sem os estornados. */
export const REGISTRADO = `(SELECT COALESCE(SUM(-m.delta_g), 0) FROM movimentacao m
  WHERE m.filamento_id = r.filamento_id AND m.tipo = 'consumo' AND m.id > r.desde
    AND NOT EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id))`;

export function listarImpressoras(db: Banco): Impressora[] {
  const rolos = db
    .prepare(
      `SELECT r.impressora_id AS impressoraId, r.filamento_id AS filamentoId, r.espaco,
              ${REGISTRADO} AS registradoG
       FROM rolo_impressora r ORDER BY r.espaco`,
    )
    .all() as unknown as (RoloMontado & { impressoraId: number })[];
  return db
    .prepare('SELECT id, nome, modelo, valores, ams FROM impressora ORDER BY nome COLLATE NOCASE')
    .all()
    .map((i) => ({
      ...(i as unknown as Pick<Impressora, 'id' | 'nome' | 'modelo' | 'ams'>),
      valores: Valores.parse(JSON.parse(i.valores as string)),
      rolos: rolos
        .filter((r) => r.impressoraId === i.id)
        .map(({ filamentoId, espaco, registradoG }) => ({ filamentoId, espaco, registradoG })),
    }));
}

export function criarImpressora(db: Banco, autor: Autor, d: z.infer<typeof DadosImpressora>) {
  return transacao(db, () => {
    recusarRepetida(db, d.nome);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO impressora (nome, modelo, valores, ams) VALUES (?, ?, ?, ?)')
      .run(d.nome, d.modelo, JSON.stringify(d.valores), d.ams ?? 0);
    auditar(db, autor.email, 'Criou impressora', d.nome);
    return { id: Number(lastInsertRowid) };
  });
}

export function editarImpressora(db: Banco, autor: Autor, impressoraId: number, d: z.infer<typeof DadosImpressora>) {
  return transacao(db, () => {
    const antes = obterImpressora(db, impressoraId);
    recusarRepetida(db, d.nome, impressoraId);
    const ams = d.ams ?? antes.ams;
    if (db.prepare('SELECT 1 FROM rolo_impressora WHERE impressora_id = ? AND espaco > ?').get(impressoraId, Math.max(1, ams))) {
      throw new ErroNegocio('Há rolos em espaços que deixariam de existir. Tire os rolos na Bancada antes.', 409);
    }
    db.prepare('UPDATE impressora SET nome = ?, modelo = ?, valores = ?, ams = ? WHERE id = ?').run(
      d.nome,
      d.modelo,
      JSON.stringify(d.valores),
      ams,
      impressoraId,
    );
    auditar(db, autor.email, 'Editou impressora', antes.nome === d.nome ? d.nome : `${antes.nome} → ${d.nome}`);
  });
}

/** `confirmar`: a pessoa aceitou perder o consumo que ainda não foi registrado. */
export const Exclusao = z.object({ confirmar: z.literal('pendencia').optional() });

/** Os cálculos salvos guardam o nome e os valores, por isso a impressora pode ser apagada. */
export function excluirImpressora(db: Banco, autor: Autor, impressoraId: number, { confirmar }: z.infer<typeof Exclusao> = {}) {
  return transacao(db, () => {
    const { nome } = obterImpressora(db, impressoraId);
    if (db.prepare('SELECT 1 FROM rolo_impressora WHERE impressora_id = ?').get(impressoraId)) {
      throw new ErroNegocio('Esta impressora tem rolos. Tire os rolos na Bancada antes de excluir.', 409);
    }
    const aberta = db.prepare("SELECT 1 FROM impressao WHERE impressora_id = ? AND situacao IN ('andamento', 'pendente')");
    if (!confirmar && aberta.get(impressoraId)) {
      throw new ErroNegocio(
        'Esta impressora tem consumo pendente ou impressão em andamento. Se excluir, esse consumo não será registrado.',
        409,
        'pendencia',
      );
    }
    db.prepare('DELETE FROM impressora WHERE id = ?').run(impressoraId);
    auditar(db, autor.email, 'Excluiu impressora', nome);
  });
}

// ---------- Cálculos salvos ----------

interface Leitor extends Autor {
  papel: string;
}
const podeExcluir = (leitor: Leitor, email: unknown) => leitor.papel === 'admin' || leitor.email === email;

type LinhaCalculo = Omit<Calculo, 'valores' | 'filamentos' | 'podeExcluir'> & {
  email: string;
  filamentoId: number;
  valores: string;
  filamentos: string | null;
};

export function listarCalculos(db: Banco, leitor: Leitor): Calculo[] {
  return db
    .prepare(
      `SELECT id, nome, impressora_id AS impressoraId, impressora_nome AS impressora, filamento_id AS filamentoId,
              filamento_nome AS filamento, filamentos, valores, custo_centavos AS custoCentavos, venda_centavos AS vendaCentavos,
              usuario_nome AS usuario, usuario_email AS email, criado_em AS criadoEm
       FROM calculo ORDER BY id DESC`,
    )
    .all()
    .map((linha) => {
      const { email, valores: texto, filamentos, ...c } = linha as unknown as LinhaCalculo;
      const valores = ValoresCalculo.parse(JSON.parse(texto));
      return {
        ...c,
        valores,
        filamentos: filamentos
          ? (JSON.parse(filamentos) as Calculo['filamentos'])
          : [{ filamentoId: c.filamentoId, nome: c.filamento, gramas: valores.pesoG, precoKg: valores.precoKg }],
        podeExcluir: podeExcluir(leitor, email),
      };
    });
}

/** Guarda nomes, valores e resultado: mudanças futuras no preço ou na impressora não alteram o que foi salvo. */
export function salvarCalculo(db: Banco, autor: Autor, d: z.infer<typeof NovoCalculo>) {
  return transacao(db, () => {
    const impressora = obterImpressora(db, d.impressoraId);
    const filamentos = d.filamentos.map((i) => {
      const f = db.prepare('SELECT material, variacao, cor, cor2 FROM filamento WHERE id = ?').get(i.filamentoId);
      if (!f) throw new ErroNegocio('Filamento não encontrado.', 404);
      return { ...i, nome: nomeFilamento(f as unknown as Parameters<typeof nomeFilamento>[0]) };
    });
    const valores = { ...d.valores, ...juntarFilamentos(filamentos) };
    if (valores.pesoG > 1_000_000) throw new ErroNegocio('O peso total é grande demais.');
    const r = calcularCusto(valores);
    const [custo, venda] = [Math.round(r.total * 100), Math.round(r.venda * 100)];
    if (!Number.isSafeInteger(venda)) throw new ErroNegocio('O valor calculado é grande demais.');
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO calculo (nome, impressora_id, impressora_nome, filamento_id, filamento_nome, filamentos, valores,
                              custo_centavos, venda_centavos, usuario_nome, usuario_email, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        d.nome,
        impressora.id,
        impressora.nome,
        filamentos[0]!.filamentoId,
        filamentos.map((f) => f.nome).join(' + '),
        JSON.stringify(filamentos),
        JSON.stringify(valores),
        custo,
        venda,
        autor.nome,
        autor.email,
        agora(),
      );
    return { id: Number(lastInsertRowid) };
  });
}

export function excluirCalculo(db: Banco, leitor: Leitor, calculoId: number) {
  return transacao(db, () => {
    const c = db.prepare('SELECT nome, usuario_email AS email FROM calculo WHERE id = ?').get(calculoId);
    if (!c) throw new ErroNegocio('Cálculo não encontrado.', 404);
    if (!podeExcluir(leitor, c.email)) {
      throw new ErroNegocio('Só quem salvou ou um administrador pode excluir este cálculo.', 403);
    }
    db.prepare('DELETE FROM calculo WHERE id = ?').run(calculoId);
    auditar(db, leitor.email, 'Excluiu cálculo', String(c.nome));
  });
}
