import { z } from 'zod';
import { ehArquivo3d, extensaoDe, FORMATO_INVALIDO } from '../compartilhado/arquivo3d.ts';
import { type Grade, GRADE_MAX, lerVaga, vagaExiste } from '../compartilhado/nomes.ts';
import type { Filamento, Local as LocalTela, Movimentacao, PaginaHistorico, Pastas, Peca } from '../compartilhado/respostas.ts';
import { agora, auditar, type Banco, ErroNegocio, transacao } from './banco.ts';

export interface Autor {
  nome: string;
  email: string;
}

const id = z.number().int().positive();
const curto = (campo: string) => z.string().trim().min(1, `Informe ${campo}.`).max(80);
const detalhe = z.string().trim().max(200).default('');
/** Onde o rolo está dentro do local. Exemplo: "Lado esquerdo". */
const posicao = z.string().trim().max(80).default('');
const tom = z.string().regex(/^(#[0-9a-f]{6})?$/i, 'Escolha um tom válido.').toLowerCase().default('');
const GRAMAS_MAX = 1_000_000;

const GRADE_INVALIDA = `Informe linhas e colunas de 1 a ${GRADE_MAX}. Se os campos não aparecerem, atualize a página.`;
const medida = z.number(GRADE_INVALIDA).int(GRADE_INVALIDA).min(1, GRADE_INVALIDA).max(GRADE_MAX, GRADE_INVALIDA);

const PARTES_MAX = 20;
const PARTES_INVALIDAS = `Informe de 0 a ${PARTES_MAX} prateleiras e gavetas. Se os campos não aparecerem, atualize a página.`;
const partes = z.object(
  {
    quantidade: z.number(PARTES_INVALIDAS).int(PARTES_INVALIDAS).min(0, PARTES_INVALIDAS).max(PARTES_MAX, PARTES_INVALIDAS),
    /** Tamanho das partes novas. As que já existem são editadas uma a uma. */
    linhas: medida,
    colunas: medida,
    /** Quantas a tela mostrava ao editar. Se mudou, outra pessoa editou antes. */
    antes: z.number().int().min(0).optional(),
  },
  PARTES_INVALIDAS,
);
const nomeLocal = { identificacao: curto('a identificação do local'), observacao: detalhe };
const DadosArmario = z
  .object({ tipo: z.literal('armario'), ...nomeLocal, prateleiras: partes, gavetas: partes })
  .refine((d) => d.prateleiras.quantidade + d.gavetas.quantidade > 0, 'Informe pelo menos uma prateleira ou gaveta.');
const DadosParte = z.object({
  tipo: z.enum(['prateleira', 'gaveta']),
  ...nomeLocal,
  linhas: medida,
  colunas: medida,
  /** Armário em que está. Nulo: local solto. */
  armarioId: id.nullable().optional(),
});
export const DadosLocal = z.discriminatedUnion('tipo', [DadosArmario, DadosParte]);

export const DadosFilamento = z.object({
  material: curto('o material'),
  /** "Tipo" na tela: acabamento ou variação do material. Exemplo: "Silk". */
  variacao: z.string().trim().max(80).default(''),
  cor: curto('a cor'),
  corHex: tom,
  /** Segunda cor do filamento dual color. Vazia quando há uma cor só. */
  cor2: z.string().trim().max(80).default(''),
  cor2Hex: tom,
  /** "caixa": novo na caixa. "saco": saco a vácuo com sílica. Obrigatória para uma tela antiga não apagar a escolha. */
  embalagem: z.enum(['', 'caixa', 'saco'], 'Informe a embalagem. Se o campo não aparecer, atualize a página.'),
  marca: z.string().trim().max(80).default(''),
  loja: curto('onde foi comprado'),
  precoCentavos: z.number().int().min(0).max(100_000_000),
  dataCompra: z.iso.date('Informe a data da compra.').refine(
    // Tolera um dia por causa do fuso horário entre o servidor e quem usa.
    (d) => d <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    'A data da compra não pode ser no futuro.',
  ),
  quantidadeG: z.number().int().min(1, 'A quantidade precisa ser maior que zero.').max(GRAMAS_MAX),
});
export const NovoFilamento = DadosFilamento.extend({ localId: id, posicao });

export const DadosPeca = z.object({
  nome: curto('o nome da peça'),
  pesoG: z.number().int().min(1, 'O peso precisa ser maior que zero.').max(GRAMAS_MAX).nullable().default(null),
  /** Sem este campo, a peça continua na pasta em que está. */
  pastaId: id.nullable().optional(),
});
export const DadosPasta = z.object({
  nome: z.string().trim().min(1, 'Informe o nome da pasta.').max(60, 'O nome da pasta pode ter até 60 letras.'),
});
export const PastaDaPeca = z.object({ pastaId: id.nullable() });

const gramasConsumo = z.number().int().min(1, 'O consumo precisa ser maior que zero.').max(GRAMAS_MAX);
export const NovaMovimentacao = z.discriminatedUnion('tipo', [
  z.object({
    tipo: z.literal('consumo'),
    filamentoId: id,
    gramas: gramasConsumo,
    detalhe,
  }),
  z.object({ tipo: z.literal('transferencia'), filamentoId: id, destinoId: id, posicao, detalhe }),
  z.object({
    tipo: z.literal('ajuste'),
    filamentoId: id,
    saldoG: z.number().int().min(0).max(GRAMAS_MAX),
    detalhe: z.string().trim().min(3, 'Explique o motivo do ajuste.').max(200),
  }),
]);

export const Configuracao = z.object({
  estoqueMinimoG: z.number().int().min(0).max(GRAMAS_MAX),
});
export type Configuracao = z.infer<typeof Configuracao>;

const CONFIG_INICIAL: Configuracao = { estoqueMinimoG: 350 };

export function lerConfiguracao(db: Banco): Configuracao {
  const linha = db.prepare('SELECT dados FROM configuracao WHERE id = 1').get();
  return linha ? Configuracao.parse(JSON.parse(linha.dados as string)) : CONFIG_INICIAL;
}

export function salvarConfiguracao(db: Banco, autor: Autor, dados: Configuracao) {
  return transacao(db, () => {
    db.prepare(
      'INSERT INTO configuracao (id, dados) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET dados = excluded.dados',
    ).run(JSON.stringify(dados));
    auditar(db, autor.email, 'Alterou a configuração');
  });
}

// ---------- Locais ----------

interface Local extends Grade {
  id: number;
  tipo: 'prateleira' | 'gaveta' | 'armario';
  identificacao: string;
  observacao: string;
  armarioId: number | null;
  /** Nome completo, usado nas mensagens e no histórico: "Armário 1, Prateleira 2". */
  caminho: string;
  ativo: number;
}

const SALDO = '(SELECT COALESCE(SUM(m.delta_g), 0) FROM movimentacao m WHERE m.filamento_id = f.id)';
/** Rolo que ocupa lugar no local: tem saldo e não está em uma impressora. */
const GUARDADO = `${SALDO} > 0 AND NOT EXISTS (SELECT 1 FROM rolo_impressora r WHERE r.filamento_id = f.id)`;
const CAMINHO = "CASE WHEN a.id IS NULL THEN l.identificacao ELSE a.identificacao || ', ' || l.identificacao END";
const LOCAIS = `SELECT l.id, l.tipo, l.identificacao, l.observacao, l.linhas, l.colunas, l.armario_id AS armarioId,
                       ${CAMINHO} AS caminho, l.ativo
                FROM local l LEFT JOIN local a ON a.id = l.armario_id`;
const NOME_PARTE = { prateleira: 'Prateleira', gaveta: 'Gaveta' } as const;
type TipoParte = keyof typeof NOME_PARTE;

function obterLocal(db: Banco, localId: number, exigirAtivo = true): Local {
  const local = db.prepare(`${LOCAIS} WHERE l.id = ?`).get(localId);
  if (!local || (exigirAtivo && !local.ativo)) throw new ErroNegocio('Local não encontrado.', 404);
  return local as unknown as Local;
}

const ORDEM = { armario: 0, prateleira: 1, gaveta: 2 };
/** "Prateleira 10" vem depois de "Prateleira 2". */
const emOrdem = (a: Local, b: Local) =>
  ORDEM[a.tipo] - ORDEM[b.tipo] || a.identificacao.localeCompare(b.identificacao, 'pt-BR', { numeric: true });

/** Prateleiras e gavetas do armário, na ordem em que aparecem na tela. */
const partesDe = (db: Banco, armarioId: number) =>
  (db.prepare(`${LOCAIS} WHERE l.armario_id = ? AND l.ativo = 1`).all(armarioId) as unknown as Local[]).sort(emOrdem);

const temRolo = (db: Banco, localId: number) =>
  db.prepare(`SELECT 1 FROM filamento f WHERE f.local_id = ? AND ${GUARDADO}`).get(localId) !== undefined;

function recusarRepetido(db: Banco, identificacao: string, armarioId: number | null, exceto = 0) {
  const repetido = db
    .prepare('SELECT 1 FROM local WHERE identificacao = ? COLLATE NOCASE AND armario_id IS ? AND ativo = 1 AND id <> ?')
    .get(identificacao, armarioId, exceto);
  if (repetido) throw new ErroNegocio(`Já existe um local com essa identificação${armarioId ? ' neste armário' : ''}.`, 409);
}

/** Diz por que o rolo não pode ficar no espaço, ou nada quando pode. Rolo esgotado ou em impressora não ocupa espaço. */
function impedimentoDaVaga(db: Banco, local: Local, posicao: string, filamentoId = 0) {
  if (!local.linhas || !lerVaga(posicao)) return undefined;
  if (!vagaExiste(local, posicao)) return `${local.caminho} não tem ${posicao}.`;
  const ocupada = db
    .prepare(`SELECT 1 FROM filamento f WHERE f.local_id = ? AND f.posicao = ? AND f.id <> ? AND ${GUARDADO}`)
    .get(local.id, posicao, filamentoId);
  return ocupada ? `Já há um rolo em ${local.caminho}, ${posicao}.` : undefined;
}

function exigirVaga(db: Banco, local: Local, posicao: string, filamentoId?: number) {
  if (partesDe(db, local.id).length) {
    throw new ErroNegocio(`Escolha uma prateleira ou gaveta de ${local.caminho}. Se elas não aparecerem, atualize a página.`, 409);
  }
  if (local.linhas && posicao && !lerVaga(posicao)) {
    throw new ErroNegocio('Escolha a linha e a coluna. Se a lista não aparecer, atualize a página.');
  }
  const impedimento = impedimentoDaVaga(db, local, posicao, filamentoId);
  if (impedimento) throw new ErroNegocio(impedimento, 409);
}

/** Cada armário vem seguido das prateleiras e gavetas dele. */
export function listarLocais(db: Banco): LocalTela[] {
  const todos = (db.prepare(`${LOCAIS} WHERE l.ativo = 1`).all() as unknown as Local[]).sort(emOrdem);
  return todos.filter((l) => !l.armarioId).flatMap((l) => [l, ...todos.filter((p) => p.armarioId === l.id)]);
}

function inserirLocal(db: Banco, l: Pick<Local, 'tipo' | 'identificacao' | 'observacao' | 'linhas' | 'colunas' | 'armarioId'>) {
  const { lastInsertRowid } = db
    .prepare('INSERT INTO local (tipo, identificacao, observacao, linhas, colunas, armario_id) VALUES (?, ?, ?, ?, ?, ?)')
    .run(l.tipo, l.identificacao, l.observacao, l.linhas, l.colunas, l.armarioId);
  return Number(lastInsertRowid);
}

/** Confere o armário escolhido para uma prateleira ou gaveta. */
function exigirArmario(db: Banco, armarioId: number, tipo: TipoParte, exceto = 0) {
  if (obterLocal(db, armarioId).tipo !== 'armario') throw new ErroNegocio('Prateleiras e gavetas só podem ficar dentro de um armário.');
  if (partesDe(db, armarioId).filter((p) => p.tipo === tipo && p.id !== exceto).length >= PARTES_MAX) {
    throw new ErroNegocio(`Um armário tem no máximo ${PARTES_MAX} ${tipo}s.`, 409);
  }
}

/** Com divisões, a grade própria do armário deixa de valer. Os rolos dele ficam, com a posição antiga em texto. */
const retirarGrade = (db: Banco, armarioId: number) =>
  db.prepare('UPDATE local SET linhas = 0, colunas = 0 WHERE id = ?').run(armarioId);

/** Cria as partes que faltam e retira as últimas que sobram, só se estiverem vazias. */
function ajustarPartes(db: Banco, armarioId: number, dados: z.infer<typeof DadosArmario>) {
  for (const [tipo, pedido] of [['prateleira', dados.prateleiras], ['gaveta', dados.gavetas]] as const) {
    const partes = partesDe(db, armarioId);
    const atuais = partes.filter((p) => p.tipo === tipo);
    if (pedido.antes !== undefined && pedido.antes !== atuais.length) {
      throw new ErroNegocio('Este armário mudou enquanto você editava. Atualize a página e tente de novo.', 409);
    }
    for (const sobra of atuais.slice(pedido.quantidade)) {
      if (temRolo(db, sobra.id)) {
        throw new ErroNegocio(`${sobra.identificacao} tem filamento guardado. Mova os rolos antes de diminuir.`, 409);
      }
      db.prepare('UPDATE local SET ativo = 0 WHERE id = ?').run(sobra.id);
    }
    const nomes = new Set(partes.map((p) => p.identificacao.toLowerCase()));
    for (let faltam = pedido.quantidade - atuais.length, numero = 1; faltam > 0; numero++) {
      const identificacao = `${NOME_PARTE[tipo]} ${numero}`;
      if (nomes.has(identificacao.toLowerCase())) continue;
      inserirLocal(db, { tipo, identificacao, observacao: '', linhas: pedido.linhas, colunas: pedido.colunas, armarioId });
      faltam--;
    }
  }
  retirarGrade(db, armarioId);
}

const resumoPartes = (d: z.infer<typeof DadosArmario>) => `prateleiras: ${d.prateleiras.quantidade}, gavetas: ${d.gavetas.quantidade}`;

export function criarLocal(db: Banco, autor: Autor, dados: z.infer<typeof DadosLocal>) {
  return transacao(db, () => {
    const armarioId = dados.tipo === 'armario' ? null : (dados.armarioId ?? null);
    if (dados.tipo !== 'armario' && armarioId) exigirArmario(db, armarioId, dados.tipo);
    recusarRepetido(db, dados.identificacao, armarioId);
    if (dados.tipo === 'armario') {
      const novo = inserirLocal(db, { ...dados, linhas: 0, colunas: 0, armarioId });
      ajustarPartes(db, novo, dados);
      auditar(db, autor.email, 'Criou local', `${dados.identificacao} (${resumoPartes(dados)})`);
      return { id: novo };
    }
    const novo = inserirLocal(db, { ...dados, armarioId });
    if (armarioId) retirarGrade(db, armarioId);
    auditar(db, autor.email, 'Criou local', obterLocal(db, novo).caminho);
    return { id: novo };
  });
}

export function editarLocal(db: Banco, autor: Autor, localId: number, dados: z.infer<typeof DadosLocal>) {
  return transacao(db, () => {
    const antes = obterLocal(db, localId);
    let armarioId: number | null = null;
    if (dados.tipo === 'armario') {
      if (antes.armarioId) throw new ErroNegocio('Um armário não pode ficar dentro de outro. Tire o local do armário antes.', 409);
    } else {
      if (partesDe(db, localId).length) throw new ErroNegocio('Este armário tem prateleiras ou gavetas e não pode mudar de tipo.', 409);
      // Tela antiga não envia o armário: nesse caso, ele continua o mesmo.
      armarioId = dados.armarioId === undefined ? antes.armarioId : dados.armarioId;
      if (armarioId === localId) throw new ErroNegocio('Um local não pode ficar dentro dele mesmo.');
      if (armarioId) exigirArmario(db, armarioId, dados.tipo, localId);
      const posicoes = db
        .prepare(`SELECT f.posicao FROM filamento f WHERE f.local_id = ? AND ${GUARDADO}`)
        .all(localId)
        .map((f) => String(f.posicao))
        .filter((p) => lerVaga(p));
      const fora = posicoes.find((p) => !vagaExiste(dados, p));
      if (fora) throw new ErroNegocio(`Há um rolo em ${fora}, fora desse tamanho. Mova o rolo antes de diminuir.`, 409);
      const repetida = posicoes.find((p, i) => posicoes.indexOf(p) !== i);
      if (repetida) throw new ErroNegocio(`Há mais de um rolo em ${repetida}. Mova um deles antes de salvar.`, 409);
    }
    recusarRepetido(db, dados.identificacao, armarioId, localId);
    const { linhas, colunas } = dados.tipo === 'armario' ? { linhas: 0, colunas: 0 } : dados;
    db.prepare(
      'UPDATE local SET tipo = ?, identificacao = ?, observacao = ?, linhas = ?, colunas = ?, armario_id = ? WHERE id = ?',
    ).run(dados.tipo, dados.identificacao, dados.observacao, linhas, colunas, armarioId, localId);
    if (dados.tipo === 'armario') ajustarPartes(db, localId, dados);
    if (armarioId) retirarGrade(db, armarioId);
    const depois = obterLocal(db, localId).caminho;
    auditar(db, autor.email, 'Editou local', `${antes.caminho} → ${depois}${dados.tipo === 'armario' ? ` (${resumoPartes(dados)})` : ''}`);
  });
}

/** O local é desativado, porque o histórico ainda aponta para ele. O armário leva junto as divisões. */
export function excluirLocal(db: Banco, autor: Autor, localId: number) {
  return transacao(db, () => {
    const local = obterLocal(db, localId);
    const ocupado = [local, ...partesDe(db, localId)].find((l) => temRolo(db, l.id));
    if (ocupado) {
      throw new ErroNegocio(`${ocupado.caminho} tem filamento guardado. Transfira os rolos antes de excluir.`, 409);
    }
    db.prepare('UPDATE local SET ativo = 0 WHERE id = ? OR armario_id = ?').run(localId, localId);
    auditar(db, autor.email, 'Excluiu local', local.caminho);
  });
}

// ---------- Filamentos ----------

/** Na impressora, o rolo não está em nenhum local: o nome da impressora aparece no lugar. */
export function listarFilamentos(db: Banco): Filamento[] {
  return db
    .prepare(
      `SELECT f.id, f.material, f.variacao, f.cor, f.cor_hex AS corHex, f.cor2, f.cor2_hex AS cor2Hex, f.marca, f.loja, f.preco_centavos AS precoCentavos,
              f.data_compra AS dataCompra, f.quantidade_g AS quantidadeG, ${SALDO} AS saldoG,
              f.embalagem, i.id AS impressoraId,
              CASE WHEN i.id IS NULL THEN f.posicao WHEN i.ams > 0 THEN 'espaço ' || r.espaco ELSE '' END AS posicao,
              CASE WHEN i.id IS NULL THEN l.id END AS localId, CASE WHEN i.id IS NULL THEN l.tipo END AS localTipo,
              CASE WHEN i.id IS NULL THEN ${CAMINHO} ELSE i.nome END AS localNome,
              CASE WHEN i.id IS NULL THEN l.armario_id END AS armarioId, CASE WHEN i.id IS NULL THEN a.identificacao END AS armarioNome
       FROM filamento f JOIN local l ON l.id = f.local_id LEFT JOIN local a ON a.id = l.armario_id
       LEFT JOIN rolo_impressora r ON r.filamento_id = f.id LEFT JOIN impressora i ON i.id = r.impressora_id
       ORDER BY f.material COLLATE NOCASE, f.cor COLLATE NOCASE, f.id`,
    )
    .all() as unknown as Filamento[];
}

export function obterFilamento(db: Banco, filamentoId: number) {
  const f = db
    .prepare(`SELECT f.id, f.local_id AS localId, f.posicao, f.quantidade_g AS quantidadeG, ${SALDO} AS saldoG FROM filamento f WHERE f.id = ?`)
    .get(filamentoId);
  if (!f) throw new ErroNegocio('Filamento não encontrado.', 404);
  return f as unknown as { id: number; localId: number; posicao: string; quantidadeG: number; saldoG: number };
}

/** Nome da impressora em que o rolo está, se estiver em uma. */
const impressoraDoRolo = (db: Banco, filamentoId: number) =>
  db
    .prepare('SELECT i.nome FROM rolo_impressora r JOIN impressora i ON i.id = r.impressora_id WHERE r.filamento_id = ?')
    .get(filamentoId)?.nome;

function recusarNaImpressora(db: Banco, filamentoId: number) {
  const nome = impressoraDoRolo(db, filamentoId);
  if (nome) throw new ErroNegocio(`Este rolo está em ${nome}. Tire da impressora, na Bancada, antes de mudar o local.`, 409);
}

interface Lancamento {
  filamentoId: number;
  tipo: string;
  delta: number;
  origem?: Local;
  origemPosicao?: string;
  destino?: Local;
  destinoPosicao?: string;
  detalhe?: string;
  estornoDe?: number;
}

/** Único ponto que grava no histórico. Chame sempre dentro de `transacao`. */
export function lancar(db: Banco, autor: Autor, l: Lancamento) {
  let perdeuVaga = false;
  if (l.delta !== 0) {
    const f = obterFilamento(db, l.filamentoId);
    if (f.saldoG + l.delta < 0) {
      throw new ErroNegocio(`Saldo insuficiente: há ${f.saldoG} g disponíveis.`, 409);
    }
    // Na impressora, o rolo não depende do local de antes: isso é conferido quando ele sai.
    const volta = l.delta > 0 && !impressoraDoRolo(db, f.id);
    if (volta && !obterLocal(db, f.localId, false).ativo) {
      throw new ErroNegocio('O local deste filamento foi excluído. Transfira o filamento para outro local antes.', 409);
    }
    // Esgotado, o rolo liberou o espaço. Se outro o ocupou, este volta sem posição.
    perdeuVaga =
      volta && f.saldoG === 0 && impedimentoDaVaga(db, obterLocal(db, f.localId, false), f.posicao, f.id) !== undefined;
  }
  const { lastInsertRowid } = db
    .prepare(
      `INSERT INTO movimentacao (filamento_id, tipo, delta_g, origem_id, origem_nome, origem_posicao,
                                 destino_id, destino_nome, destino_posicao,
                                 detalhe, estorno_de, usuario_nome, usuario_email, criado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      l.filamentoId,
      l.tipo,
      l.delta,
      l.origem?.id ?? null,
      l.origem?.caminho ?? null,
      l.origemPosicao ?? '',
      l.destino?.id ?? null,
      l.destino?.caminho ?? null,
      l.destinoPosicao ?? '',
      l.detalhe ?? '',
      l.estornoDe ?? null,
      autor.nome,
      autor.email,
      agora(),
    );
  if (perdeuVaga) db.prepare("UPDATE filamento SET posicao = '' WHERE id = ?").run(l.filamentoId);
  // Rolo que deixou de estar cheio foi aberto: não é mais "Novo na caixa".
  db.prepare(`UPDATE filamento AS f SET embalagem = '' WHERE f.id = ? AND f.embalagem = 'caixa' AND ${SALDO} < f.quantidade_g`).run(
    l.filamentoId,
  );
  return { id: Number(lastInsertRowid), saldoG: obterFilamento(db, l.filamentoId).saldoG };
}

/** Valores na ordem usada pelo INSERT e pelo UPDATE. Sem segunda cor, o tom dela é descartado. */
const colunas = (d: z.infer<typeof DadosFilamento>) => [
  d.material, d.variacao, d.cor, d.corHex, d.cor2, d.cor2 && d.cor2Hex, d.marca, d.loja,
  d.precoCentavos, d.dataCompra, d.quantidadeG, d.embalagem,
];

export function criarFilamento(db: Banco, autor: Autor, d: z.infer<typeof NovoFilamento>) {
  return transacao(db, () => {
    const destino = obterLocal(db, d.localId);
    exigirVaga(db, destino, d.posicao);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO filamento (material, variacao, cor, cor_hex, cor2, cor2_hex, marca, loja, preco_centavos, data_compra,
                                quantidade_g, embalagem, local_id, posicao, criado_em)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...colunas(d), d.localId, d.posicao, agora());
    const filamentoId = Number(lastInsertRowid);
    lancar(db, autor, { filamentoId, tipo: 'compra', delta: d.quantidadeG, destino, destinoPosicao: d.posicao, detalhe: d.loja });
    return { id: filamentoId };
  });
}

export function editarFilamento(db: Banco, autor: Autor, filamentoId: number, d: z.infer<typeof DadosFilamento>) {
  return transacao(db, () => {
    const antes = obterFilamento(db, filamentoId);
    const diferenca = d.quantidadeG - antes.quantidadeG;
    if (diferenca !== 0) {
      const compraEstornada = db
        .prepare(
          `SELECT 1 FROM movimentacao e JOIN movimentacao c ON c.id = e.estorno_de
           WHERE c.filamento_id = ? AND c.tipo = 'compra'`,
        )
        .get(filamentoId);
      if (compraEstornada) throw new ErroNegocio('A compra foi estornada. A quantidade não pode mais mudar.', 409);
      lancar(db, autor, {
        filamentoId,
        tipo: 'correcao',
        delta: diferenca,
        detalhe: `Quantidade comprada: de ${antes.quantidadeG} g para ${d.quantidadeG} g`,
      });
    }
    db.prepare(
      `UPDATE filamento SET material = ?, variacao = ?, cor = ?, cor_hex = ?, cor2 = ?, cor2_hex = ?, marca = ?, loja = ?,
                            preco_centavos = ?, data_compra = ?, quantidade_g = ?, embalagem = ?
       WHERE id = ?`,
    ).run(...colunas(d), filamentoId);
    if (d.embalagem === 'caixa' && obterFilamento(db, filamentoId).saldoG < d.quantidadeG) {
      throw new ErroNegocio('Este rolo já foi usado e não pode ficar como "Novo na caixa".', 409);
    }
    auditar(db, autor.email, 'Editou filamento', `#${filamentoId} ${d.material} ${d.cor}`);
  });
}

// ---------- Peças ----------

function obterPeca(db: Banco, pecaId: number) {
  const peca = db.prepare('SELECT nome FROM peca WHERE id = ?').get(pecaId);
  if (!peca) throw new ErroNegocio('Peça não encontrada.', 404);
  return peca as { nome: string };
}

function recusarPecaRepetida(db: Banco, nome: string, exceto = 0) {
  if (db.prepare('SELECT 1 FROM peca WHERE nome = ? COLLATE NOCASE AND id <> ?').get(nome, exceto)) {
    throw new ErroNegocio('Já existe uma peça com esse nome.', 409);
  }
}

export function listarPecas(db: Banco): Peca[] {
  return db
    .prepare(
      `SELECT p.id, p.nome, p.peso_g AS pesoG, p.pasta_id AS pastaId, s.arquivo AS stlArquivo, length(s.conteudo) AS stlBytes,
              s.miniatura_versao AS miniatura
       FROM peca p LEFT JOIN peca_stl s ON s.peca_id = p.id ORDER BY p.nome COLLATE NOCASE`,
    )
    .all() as unknown as Peca[];
}

export function criarPeca(db: Banco, autor: Autor, d: z.infer<typeof DadosPeca>) {
  return transacao(db, () => {
    recusarPecaRepetida(db, d.nome);
    if (d.pastaId) obterPasta(db, d.pastaId);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO peca (nome, peso_g, pasta_id) VALUES (?, ?, ?)')
      .run(d.nome, d.pesoG, d.pastaId ?? null);
    auditar(db, autor.email, 'Criou peça', d.nome);
    return { id: Number(lastInsertRowid) };
  });
}

export function editarPeca(db: Banco, autor: Autor, pecaId: number, d: z.infer<typeof DadosPeca>) {
  return transacao(db, () => {
    const antes = obterPeca(db, pecaId);
    recusarPecaRepetida(db, d.nome, pecaId);
    db.prepare('UPDATE peca SET nome = ?, peso_g = ? WHERE id = ?').run(d.nome, d.pesoG, pecaId);
    if (d.pastaId !== undefined) guardarNaPasta(db, pecaId, d.pastaId);
    auditar(db, autor.email, 'Editou peça', antes.nome === d.nome ? d.nome : `${antes.nome} → ${d.nome}`);
  });
}

/** O histórico guarda o nome da peça, por isso ela pode ser apagada. */
export function excluirPeca(db: Banco, autor: Autor, pecaId: number) {
  return transacao(db, () => {
    const { nome } = obterPeca(db, pecaId);
    db.prepare('DELETE FROM peca WHERE id = ?').run(pecaId);
    auditar(db, autor.email, 'Excluiu peça', nome);
  });
}

// ---------- Pastas do Acervo ----------

function obterPasta(db: Banco, pastaId: number) {
  const linha = db.prepare('SELECT nome FROM pasta WHERE id = ?').get(pastaId);
  if (!linha) throw new ErroNegocio('Pasta não encontrada.', 404);
  return linha as { nome: string };
}
function recusarPastaRepetida(db: Banco, nome: string, exceto = 0) {
  if (db.prepare('SELECT 1 FROM pasta WHERE nome = ? AND id <> ?').get(nome, exceto)) {
    throw new ErroNegocio('Já existe uma pasta com esse nome.', 409);
  }
}
function guardarNaPasta(db: Banco, pecaId: number, pastaId: number | null) {
  if (pastaId) obterPasta(db, pastaId);
  db.prepare('UPDATE peca SET pasta_id = ? WHERE id = ?').run(pastaId, pecaId);
}

/** Pastas em ordem alfabética, com a quantidade de peças de cada uma. */
export function listarPastas(db: Banco): Pastas {
  const pastas = db
    .prepare('SELECT a.id, a.nome, COUNT(p.id) AS total FROM pasta a LEFT JOIN peca p ON p.pasta_id = a.id GROUP BY a.id')
    .all() as { id: number; nome: string; total: number }[];
  pastas.sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR', { numeric: true }));
  const { n } = db.prepare('SELECT COUNT(*) AS n FROM peca WHERE pasta_id IS NULL').get() as { n: number };
  return { pastas, semPasta: n };
}

export function criarPasta(db: Banco, autor: Autor, { nome }: z.infer<typeof DadosPasta>) {
  return transacao(db, () => {
    recusarPastaRepetida(db, nome);
    const { lastInsertRowid } = db.prepare('INSERT INTO pasta (nome) VALUES (?)').run(nome);
    auditar(db, autor.email, 'Criou pasta', nome);
    return { id: Number(lastInsertRowid) };
  });
}

export function renomearPasta(db: Banco, autor: Autor, pastaId: number, { nome }: z.infer<typeof DadosPasta>) {
  return transacao(db, () => {
    const antes = obterPasta(db, pastaId);
    recusarPastaRepetida(db, nome, pastaId);
    db.prepare('UPDATE pasta SET nome = ? WHERE id = ?').run(nome, pastaId);
    auditar(db, autor.email, 'Renomeou pasta', `${antes.nome} → ${nome}`);
  });
}

/** As peças continuam no Acervo, sem pasta. */
export function excluirPasta(db: Banco, autor: Autor, pastaId: number) {
  return transacao(db, () => {
    const { nome } = obterPasta(db, pastaId);
    db.prepare('UPDATE peca SET pasta_id = NULL WHERE pasta_id = ?').run(pastaId);
    db.prepare('DELETE FROM pasta WHERE id = ?').run(pastaId);
    auditar(db, autor.email, 'Excluiu pasta', nome);
  });
}

export function moverPeca(db: Banco, pecaId: number, { pastaId }: z.infer<typeof PastaDaPeca>) {
  return transacao(db, () => {
    obterPeca(db, pecaId);
    guardarNaPasta(db, pecaId, pastaId);
  });
}

// ---------- Arquivo 3D da peça ----------

/** A tabela e as rotas guardam o nome "stl", de quando só esse formato era aceito. */
export const STL_MAX_BYTES = 50 * 1024 * 1024;

/** Binário: cabeçalho de 84 bytes e 50 por triângulo. Texto: começa com "solid" e tem faces. */
function ehStl(b: Buffer) {
  if (b.length >= 84) {
    const triangulos = b.readUInt32LE(80);
    if (triangulos > 0 && b.length === 84 + triangulos * 50) return true;
  }
  return /^\s*solid\b/i.test(b.toString('latin1', 0, 200)) && b.includes('facet') && b.includes('endsolid');
}

/** STL e 3MF são conferidos pelo conteúdo. Nos outros formatos, vale a extensão: o arquivo só é guardado e baixado. */
function conferirConteudo(extensao: string, b: Buffer) {
  if (b.length === 0) throw new ErroNegocio('O arquivo está vazio.');
  if (extensao === 'stl' && !ehStl(b)) throw new ErroNegocio('O arquivo não é um STL válido.');
  // O 3MF é um zip com pelo menos um arquivo .model.
  if (extensao === '3mf' && !(b.readUInt32BE(0) === 0x504b0304 && b.includes('.model'))) {
    throw new ErroNegocio('O arquivo não é um 3MF válido.');
  }
}

/** Só o nome, sem pasta nem caracteres de controle, terminado em uma das extensões aceitas. */
function nomeSeguro(nome: string) {
  const limpo = (nome.split(/[\\/]/).at(-1) ?? '')
    .replace(/[\p{C}<>:"|?*]/gu, '')
    .trim();
  if (!ehArquivo3d(limpo)) throw new ErroNegocio(FORMATO_INVALIDO);
  const extensao = extensaoDe(limpo);
  const base = [...limpo.slice(0, -extensao.length - 1).trim()].slice(0, 100).join('');
  return { arquivo: `${base || 'peca'}.${extensao}`, extensao };
}

export function salvarStl(db: Banco, autor: Autor, pecaId: number, nomeArquivo: string, conteudo: Buffer) {
  const { arquivo, extensao } = nomeSeguro(nomeArquivo);
  conferirConteudo(extensao, conteudo);
  return transacao(db, () => {
    const { nome } = obterPeca(db, pecaId);
    db.prepare(
      `INSERT INTO peca_stl (peca_id, arquivo, conteudo) VALUES (?, ?, ?)
       ON CONFLICT (peca_id) DO UPDATE SET arquivo = excluded.arquivo, conteudo = excluded.conteudo, miniatura = NULL,
           miniatura_versao = NULL`,
    ).run(pecaId, arquivo, conteudo);
    auditar(db, autor.email, 'Enviou arquivo 3D', `${nome}: ${arquivo}`);
  });
}

export function lerStl(db: Banco, pecaId: number) {
  const linha = db.prepare('SELECT arquivo, conteudo FROM peca_stl WHERE peca_id = ?').get(pecaId);
  if (!linha) throw new ErroNegocio('Esta peça não tem arquivo 3D.', 404);
  return linha as { arquivo: string; conteudo: Uint8Array<ArrayBuffer> };
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Miniatura em PNG. `stlBytes` confirma que ela é do arquivo atual. */
export const Miniatura = z.object({ png: z.base64('Imagem inválida.').min(1).max(60_000), stlBytes: id });

export function salvarMiniatura(db: Banco, pecaId: number, d: z.infer<typeof Miniatura>) {
  const png = Buffer.from(d.png, 'base64');
  const lado = (posicao: number) => png.readUInt32BE(posicao);
  if (png.length < 24 || !png.subarray(0, 8).equals(PNG) || lado(16) > 512 || lado(20) > 512) {
    throw new ErroNegocio('Imagem inválida.');
  }
  return transacao(db, () => {
    const { changes } = db
      .prepare('UPDATE peca_stl SET miniatura = ?, miniatura_versao = ? WHERE peca_id = ? AND length(conteudo) = ?')
      .run(png, crypto.randomUUID(), pecaId, d.stlBytes);
    if (!changes) throw new ErroNegocio('O arquivo 3D mudou. Atualize a página.', 409);
  });
}

export function lerMiniatura(db: Banco, pecaId: number) {
  const linha = db.prepare('SELECT miniatura FROM peca_stl WHERE peca_id = ? AND miniatura IS NOT NULL').get(pecaId);
  if (!linha) throw new ErroNegocio('Esta peça não tem miniatura.', 404);
  return linha.miniatura as Uint8Array<ArrayBuffer>;
}

export function removerStl(db: Banco, autor: Autor, pecaId: number) {
  return transacao(db, () => {
    const { nome } = obterPeca(db, pecaId);
    const { changes } = db.prepare('DELETE FROM peca_stl WHERE peca_id = ?').run(pecaId);
    if (!changes) throw new ErroNegocio('Esta peça não tem arquivo 3D.', 404);
    auditar(db, autor.email, 'Removeu arquivo 3D', nome);
  });
}

// ---------- Movimentações ----------

export function movimentar(db: Banco, autor: Autor, m: z.infer<typeof NovaMovimentacao>) {
  return transacao(db, () => {
    const f = obterFilamento(db, m.filamentoId);
    const base = { filamentoId: f.id, tipo: m.tipo, detalhe: m.detalhe };
    if (m.tipo === 'consumo') return lancar(db, autor, { ...base, delta: -m.gramas });
    if (m.tipo === 'ajuste') {
      if (m.saldoG === f.saldoG) throw new ErroNegocio('O saldo informado é igual ao atual.');
      return lancar(db, autor, { ...base, delta: m.saldoG - f.saldoG });
    }
    recusarNaImpressora(db, f.id);
    if (m.destinoId === f.localId && m.posicao === f.posicao) {
      throw new ErroNegocio('O filamento já está nesse local e nessa posição.');
    }
    return transferir(db, autor, f, m);
  });
}

export const NovosConsumos = z.object({
  detalhe,
  rolos: z
    .array(z.object({ filamentoId: id, gramas: gramasConsumo }))
    .min(1)
    .max(16)
    .refine((r) => new Set(r.map((x) => x.filamentoId)).size === r.length, 'O mesmo rolo foi informado mais de uma vez.'),
});

/** Consumo de vários rolos na mesma impressão: grava todos ou nenhum. */
export function consumirVarios(db: Banco, autor: Autor, d: z.infer<typeof NovosConsumos>) {
  return transacao(db, () => ({
    ids: d.rolos.map((r) => lancar(db, autor, { filamentoId: r.filamentoId, tipo: 'consumo', delta: -r.gramas, detalhe: d.detalhe }).id),
  }));
}

function transferir(
  db: Banco,
  autor: Autor,
  f: ReturnType<typeof obterFilamento>,
  { destinoId, posicao, detalhe }: { destinoId: number; posicao: string; detalhe?: string },
) {
  const origem = obterLocal(db, f.localId, false);
  const destino = obterLocal(db, destinoId);
  exigirVaga(db, destino, posicao, f.id);
  if (f.saldoG === 0 && destino.linhas && posicao) throw new ErroNegocio('Um rolo esgotado não ocupa espaço no local.', 409);
  db.prepare('UPDATE filamento SET local_id = ?, posicao = ? WHERE id = ?').run(destino.id, posicao, f.id);
  return lancar(db, autor, {
    filamentoId: f.id,
    tipo: 'transferencia',
    detalhe,
    delta: 0,
    origem,
    origemPosicao: f.posicao,
    destino,
    destinoPosicao: posicao,
  });
}

/** Lugar escolhido para o rolo que sai da impressora. */
export const Destino = z.object({ localId: id, posicao });

/**
 * Guarda o rolo que saiu da impressora e devolve onde ele ficou. Sem destino, volta ao lugar de antes;
 * se outro rolo o ocupou, fica sem posição. Chame sempre dentro de `transacao`.
 */
export function guardar(db: Banco, autor: Autor, filamentoId: number, destino?: z.infer<typeof Destino>) {
  const f = obterFilamento(db, filamentoId);
  if (f.saldoG === 0) return '';
  if (destino && (destino.localId !== f.localId || destino.posicao !== f.posicao)) {
    transferir(db, autor, f, { destinoId: destino.localId, posicao: destino.posicao });
  } else if (impedimentoDaVaga(db, obterLocal(db, f.localId, false), f.posicao, f.id)) {
    db.prepare("UPDATE filamento SET posicao = '' WHERE id = ?").run(f.id);
  }
  const { localId, posicao } = obterFilamento(db, filamentoId);
  const local = obterLocal(db, localId, false);
  return [local.caminho, posicao, !local.ativo && 'que foi excluído'].filter(Boolean).join(', ');
}

export const Estornos = z.object({ ids: z.array(id).min(1).max(16) });

/** Estorna uma ou mais movimentações: todas ou nenhuma. */
export const estornar = (db: Banco, autor: Autor, ...ids: number[]) =>
  transacao(db, () => ids.map((movimentacaoId) => gravarEstorno(db, autor, movimentacaoId)));

/** Chame sempre dentro de `transacao`. */
export function gravarEstorno(db: Banco, autor: Autor, movimentacaoId: number) {
  const m = db.prepare('SELECT * FROM movimentacao WHERE id = ?').get(movimentacaoId) as
    | {
        id: number;
        filamento_id: number;
        tipo: string;
        delta_g: number;
        origem_id: number;
        origem_posicao: string;
        destino_id: number;
        destino_posicao: string;
      }
    | undefined;
  if (!m) throw new ErroNegocio('Movimentação não encontrada.', 404);
  if (m.tipo === 'estorno') throw new ErroNegocio('Um estorno não pode ser estornado.', 409);
  if (m.tipo === 'correcao') {
    throw new ErroNegocio('Para desfazer esta correção, edite a quantidade do filamento.', 409);
  }
  if (db.prepare('SELECT 1 FROM movimentacao WHERE estorno_de = ?').get(m.id)) {
    throw new ErroNegocio('Esta movimentação já foi estornada.', 409);
  }
  const f = obterFilamento(db, m.filamento_id);
  const base = { filamentoId: f.id, tipo: 'estorno', estornoDe: m.id };
  if (m.tipo === 'transferencia') {
    recusarNaImpressora(db, f.id);
    if (f.localId !== m.destino_id || f.posicao !== m.destino_posicao) {
      throw new ErroNegocio('O filamento já mudou de lugar depois disso. Registre uma nova transferência.', 409);
    }
    const origem = obterLocal(db, m.destino_id, false);
    const destino = obterLocal(db, m.origem_id);
    const impedimento = impedimentoDaVaga(db, destino, m.origem_posicao, f.id);
    if (impedimento) throw new ErroNegocio(`${impedimento} Registre uma nova transferência.`, 409);
    db.prepare('UPDATE filamento SET local_id = ?, posicao = ? WHERE id = ?').run(destino.id, m.origem_posicao, f.id);
    return lancar(db, autor, {
      ...base,
      delta: 0,
      origem,
      origemPosicao: m.destino_posicao,
      destino,
      destinoPosicao: m.origem_posicao,
    });
  }
  if (m.tipo === 'compra' && f.saldoG !== f.quantidadeG) {
    throw new ErroNegocio('Este filamento já teve consumo ou ajuste. Estorne essas movimentações antes da compra.', 409);
  }
  // O estorno da compra zera o saldo inteiro, inclusive correções de quantidade.
  const lancado = lancar(db, autor, { ...base, delta: m.tipo === 'compra' ? -f.saldoG : -m.delta_g });
  if (m.tipo === 'consumo') {
    // O consumo desfeito volta a ficar pendente na impressão de que veio.
    db.prepare(
      `UPDATE impressao SET situacao = 'pendente' WHERE situacao = 'registrada'
       AND id = (SELECT impressao_id FROM impressao_consumo WHERE movimentacao_id = ?)`,
    ).run(m.id);
  }
  return lancado;
}

const TIPOS_MOVIMENTACAO = ['compra', 'consumo', 'transferencia', 'ajuste', 'correcao', 'estorno'] as const;
const Codigo = z.coerce.number().int().positive();
/** `de` entra no período e `ate` fica de fora. A tela envia os limites no fuso de quem usa. */
export const FiltroMovimentacoes = z.object({
  filamentoId: Codigo.optional(),
  antesDe: Codigo.optional(),
  tipo: z.enum(TIPOS_MOVIMENTACAO).optional(),
  de: z.iso.datetime({ precision: 3 }).optional(),
  ate: z.iso.datetime({ precision: 3 }).optional(),
});

export function listarMovimentacoes(db: Banco, filtro: z.infer<typeof FiltroMovimentacoes>): PaginaHistorico {
  const LIMITE = 50;
  const recorte = { filamento: filtro.filamentoId ?? null, de: filtro.de ?? null, ate: filtro.ate ?? null };
  const RECORTE = `(:filamento IS NULL OR m.filamento_id = :filamento)
                   AND (:de IS NULL OR m.criado_em >= :de) AND (:ate IS NULL OR m.criado_em < :ate)`;
  // Consumo estornado não foi gasto, por isso fica fora da soma.
  const soma = db
    .prepare(
      `SELECT COALESCE(SUM(-m.delta_g), 0) AS total FROM movimentacao m
       WHERE m.tipo = 'consumo' AND ${RECORTE} AND NOT EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id)`,
    )
    .get(recorte)!;
  const itens = db
    .prepare(
      `SELECT m.id, m.filamento_id AS filamentoId, f.material, f.variacao, f.cor, f.cor2, m.tipo, m.delta_g AS deltaG,
              m.origem_nome AS origem, m.origem_posicao AS origemPosicao,
              m.destino_nome AS destino, m.destino_posicao AS destinoPosicao, m.detalhe, m.estorno_de AS estornoDe,
              m.usuario_nome AS usuario, m.criado_em AS criadoEm,
              EXISTS (SELECT 1 FROM movimentacao e WHERE e.estorno_de = m.id) AS estornada
       FROM movimentacao m JOIN filamento f ON f.id = m.filamento_id
       WHERE ${RECORTE} AND (:tipo IS NULL OR m.tipo = :tipo) AND (:antes IS NULL OR m.id < :antes)
       ORDER BY m.id DESC LIMIT ${LIMITE + 1}`,
    )
    .all({ ...recorte, tipo: filtro.tipo ?? null, antes: filtro.antesDe ?? null }) as unknown as Movimentacao[];
  return { itens: itens.slice(0, LIMITE), temMais: itens.length > LIMITE, consumoG: Number(soma.total) };
}
