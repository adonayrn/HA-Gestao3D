import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as proximoCiclo } from 'node:timers/promises';

export type Banco = DatabaseSync;

/** Erro previsto, cuja mensagem pode ser mostrada a quem usa o sistema. */
export class ErroNegocio extends Error {
  status: 400 | 401 | 403 | 404 | 409 | 429 | 503;
  /** Para a tela reconhecer o erro sem depender do texto. */
  codigo?: string;
  constructor(mensagem: string, status: ErroNegocio['status'] = 400, codigo?: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS autorizado (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  papel TEXT NOT NULL CHECK (papel IN ('admin', 'usuario')),
  criado_em TEXT NOT NULL
) STRICT;

-- Usuários do Home Assistant. Quem saiu continua aqui, inativo, para a auditoria mostrar o nome.
CREATE TABLE IF NOT EXISTS usuario_ha (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  nome TEXT NOT NULL,
  login TEXT NOT NULL,
  ativo INTEGER NOT NULL CHECK (ativo IN (0, 1))
) STRICT;

CREATE TABLE IF NOT EXISTS link_acesso (
  email TEXT PRIMARY KEY REFERENCES autorizado(email) ON DELETE CASCADE,
  hash TEXT NOT NULL UNIQUE,
  expira_em TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS local (
  id INTEGER PRIMARY KEY,
  tipo TEXT NOT NULL CHECK (tipo IN ('prateleira', 'gaveta', 'armario')),
  identificacao TEXT NOT NULL,
  observacao TEXT NOT NULL DEFAULT '',
  ativo INTEGER NOT NULL DEFAULT 1
) STRICT;

CREATE TABLE IF NOT EXISTS filamento (
  id INTEGER PRIMARY KEY,
  material TEXT NOT NULL,
  cor TEXT NOT NULL,
  marca TEXT NOT NULL DEFAULT '',
  loja TEXT NOT NULL,
  preco_centavos INTEGER NOT NULL CHECK (preco_centavos >= 0),
  data_compra TEXT NOT NULL,
  quantidade_g INTEGER NOT NULL CHECK (quantidade_g > 0),
  local_id INTEGER NOT NULL REFERENCES local(id),
  criado_em TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS movimentacao (
  id INTEGER PRIMARY KEY,
  filamento_id INTEGER NOT NULL REFERENCES filamento(id),
  tipo TEXT NOT NULL CHECK (tipo IN ('compra', 'consumo', 'transferencia', 'ajuste', 'correcao', 'estorno')),
  delta_g INTEGER NOT NULL,
  origem_id INTEGER REFERENCES local(id),
  origem_nome TEXT,
  destino_id INTEGER REFERENCES local(id),
  destino_nome TEXT,
  detalhe TEXT NOT NULL DEFAULT '',
  estorno_de INTEGER UNIQUE REFERENCES movimentacao(id),
  usuario_nome TEXT NOT NULL,
  usuario_email TEXT NOT NULL,
  criado_em TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS movimentacao_filamento ON movimentacao (filamento_id);

CREATE TABLE IF NOT EXISTS auditoria (
  id INTEGER PRIMARY KEY,
  usuario_email TEXT NOT NULL,
  acao TEXT NOT NULL,
  detalhe TEXT NOT NULL DEFAULT '',
  criado_em TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS configuracao (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  dados TEXT NOT NULL
) STRICT;

-- Destino da cópia do banco e resultado da última, em JSON.
CREATE TABLE IF NOT EXISTS copia (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  config TEXT NOT NULL,
  estado TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS impressora (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
  modelo TEXT NOT NULL DEFAULT '',
  valores TEXT NOT NULL
) STRICT;

-- Rolos que estão em cada impressora. "desde" é a última movimentação antes de o rolo entrar.
CREATE TABLE IF NOT EXISTS rolo_impressora (
  filamento_id INTEGER PRIMARY KEY REFERENCES filamento(id),
  impressora_id INTEGER NOT NULL REFERENCES impressora(id),
  espaco INTEGER NOT NULL CHECK (espaco BETWEEN 1 AND 16),
  desde INTEGER NOT NULL,
  UNIQUE (impressora_id, espaco)
) STRICT;

-- Como ler cada impressora. Sem linha: sem conexão. Código e acesso ficam cifrados.
CREATE TABLE IF NOT EXISTS conexao_impressora (
  impressora_id INTEGER PRIMARY KEY REFERENCES impressora(id) ON DELETE CASCADE,
  modo TEXT NOT NULL DEFAULT 'nenhuma' CHECK (modo IN ('nenhuma', 'local', 'nuvem')),
  local_ip TEXT NOT NULL DEFAULT '',
  local_serie TEXT NOT NULL DEFAULT '',
  local_codigo TEXT NOT NULL DEFAULT '',
  -- Impressão digital SHA-256 do certificado. Vazia até a primeira conexão aceita.
  local_digital TEXT NOT NULL DEFAULT '',
  -- Do e-mail, só a forma mascarada é guardada.
  nuvem_acesso TEXT NOT NULL DEFAULT '',
  nuvem_email TEXT NOT NULL DEFAULT '',
  nuvem_usuario TEXT NOT NULL DEFAULT '',
  nuvem_expira_em TEXT NOT NULL DEFAULT '',
  nuvem_serie TEXT NOT NULL DEFAULT ''
) STRICT;

-- Impressões acompanhadas. A pendência de consumo é a linha com situação 'pendente'.
CREATE TABLE IF NOT EXISTS impressao (
  id INTEGER PRIMARY KEY,
  impressora_id INTEGER NOT NULL REFERENCES impressora(id) ON DELETE CASCADE,
  -- 'id:<identificação da impressora>' ou, sem ela, 's:<uuid>'.
  chave TEXT NOT NULL,
  -- Aparelho em que começou. Nunca sai do servidor.
  serie TEXT NOT NULL,
  nome TEXT NOT NULL,
  situacao TEXT NOT NULL CHECK (situacao IN ('andamento', 'pendente', 'registrada', 'descartada')),
  resultado TEXT NOT NULL DEFAULT '' CHECK (resultado IN ('', 'concluida', 'interrompida', 'incerto')),
  inicio_em TEXT NOT NULL,
  fim_em TEXT,
  -- Maior que zero: o acompanhamento começou no meio da impressão.
  progresso_inicial INTEGER NOT NULL CHECK (progresso_inicial BETWEEN 0 AND 100),
  progresso INTEGER NOT NULL CHECK (progresso BETWEEN 0 AND 100),
  -- Previsto pelo fatiador.
  tempo_min INTEGER CHECK (tempo_min >= 0),
  -- Última movimentação antes do início.
  desde INTEGER NOT NULL,
  -- Em JSON: rolos montados no início e filamentos previstos. Sem filamentos: peso não obtido.
  rolos TEXT NOT NULL DEFAULT '[]',
  filamentos TEXT NOT NULL DEFAULT '[]',
  -- Em JSON: filamentos que saíram da soma sem consumo, porque a pessoa informou menos ao tirar o rolo.
  ignorados TEXT NOT NULL DEFAULT '[]',
  UNIQUE (impressora_id, chave),
  CHECK ((situacao = 'andamento') = (resultado = ''))
) STRICT;
CREATE UNIQUE INDEX IF NOT EXISTS impressao_em_andamento ON impressao (impressora_id) WHERE situacao = 'andamento';

-- Consumos gravados por uma impressão. "indices": filamentos cobertos, em JSON.
CREATE TABLE IF NOT EXISTS impressao_consumo (
  movimentacao_id INTEGER PRIMARY KEY REFERENCES movimentacao(id),
  impressao_id INTEGER NOT NULL REFERENCES impressao(id) ON DELETE CASCADE,
  indices TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS impressao_consumo_impressao ON impressao_consumo (impressao_id);

CREATE TABLE IF NOT EXISTS calculo (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL,
  impressora_id INTEGER REFERENCES impressora(id) ON DELETE SET NULL,
  impressora_nome TEXT NOT NULL,
  filamento_id INTEGER NOT NULL REFERENCES filamento(id),
  filamento_nome TEXT NOT NULL,
  valores TEXT NOT NULL,
  custo_centavos INTEGER NOT NULL CHECK (custo_centavos >= 0),
  venda_centavos INTEGER NOT NULL CHECK (venda_centavos >= 0),
  usuario_nome TEXT NOT NULL,
  usuario_email TEXT NOT NULL,
  criado_em TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS pasta (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE COLLATE NOCASE
) STRICT;

CREATE TABLE IF NOT EXISTS peca (
  id INTEGER PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE COLLATE NOCASE,
  peso_g INTEGER CHECK (peso_g > 0)
) STRICT;

CREATE TABLE IF NOT EXISTS peca_stl (
  peca_id INTEGER PRIMARY KEY REFERENCES peca(id) ON DELETE CASCADE,
  arquivo TEXT NOT NULL,
  conteudo BLOB NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS movimentacao_sem_edicao BEFORE UPDATE ON movimentacao
BEGIN SELECT RAISE(ABORT, 'O histórico não pode ser editado'); END;
CREATE TRIGGER IF NOT EXISTS movimentacao_sem_exclusao BEFORE DELETE ON movimentacao
BEGIN SELECT RAISE(ABORT, 'O histórico não pode ser apagado'); END;
CREATE TRIGGER IF NOT EXISTS auditoria_sem_edicao BEFORE UPDATE ON auditoria
BEGIN SELECT RAISE(ABORT, 'A auditoria não pode ser editada'); END;
CREATE TRIGGER IF NOT EXISTS auditoria_sem_exclusao BEFORE DELETE ON auditoria
BEGIN SELECT RAISE(ABORT, 'A auditoria não pode ser apagada'); END;
`;

// Colunas criadas depois da primeira versão: bancos existentes também as recebem.
const COLUNAS_NOVAS = [
  ['filamento', 'cor_hex', "TEXT NOT NULL DEFAULT ''"],
  ['filamento', 'posicao', "TEXT NOT NULL DEFAULT ''"],
  ['filamento', 'variacao', "TEXT NOT NULL DEFAULT ''"],
  ['filamento', 'cor2', "TEXT NOT NULL DEFAULT ''"],
  ['filamento', 'cor2_hex', "TEXT NOT NULL DEFAULT ''"],
  ['filamento', 'embalagem', "TEXT NOT NULL DEFAULT '' CHECK (embalagem IN ('', 'caixa', 'saco'))"],
  ['local', 'linhas', 'INTEGER NOT NULL DEFAULT 0 CHECK (linhas BETWEEN 0 AND 20)'],
  ['local', 'colunas', 'INTEGER NOT NULL DEFAULT 0 CHECK (colunas BETWEEN 0 AND 20)'],
  // Armário em que a prateleira ou a gaveta está. Vazio: local solto.
  ['local', 'armario_id', 'INTEGER REFERENCES local(id)'],
  // Filamentos que o AMS comporta. Zero: sem AMS, um rolo por vez.
  ['impressora', 'ams', 'INTEGER NOT NULL DEFAULT 0 CHECK (ams BETWEEN 0 AND 16)'],
  // Lista em JSON: rolo, nome, gramas e preço. Vazia nos cálculos antigos, que tinham um filamento só.
  ['calculo', 'filamentos', "TEXT NOT NULL DEFAULT ''"],
  ['impressao', 'ignorados', "TEXT NOT NULL DEFAULT '[]'"],
  // Pasta do Acervo. Vazia: sem pasta.
  ['peca', 'pasta_id', 'INTEGER REFERENCES pasta(id) ON DELETE SET NULL'],
  // Imagem PNG criada no navegador. Nula até alguém abrir o Acervo.
  ['peca_stl', 'miniatura', 'BLOB'],
  // Muda a cada imagem nova e vai no endereço dela, para o navegador não mostrar a antiga.
  ['peca_stl', 'miniatura_versao', 'TEXT'],
  ['movimentacao', 'origem_posicao', "TEXT NOT NULL DEFAULT ''"],
  ['movimentacao', 'destino_posicao', "TEXT NOT NULL DEFAULT ''"],
] as const;

const VALORES_INICIAIS = { potenciaW: 120, tarifaKwh: 0.95, desgasteHora: 0.5, maoDeObra: 5, perdasPct: 5, lucroPct: 50 };

/** Os valores padrão eram gerais: a primeira impressora recebe os que já estavam em uso. */
function criarPrimeiraImpressora(db: Banco) {
  const linha = db.prepare('SELECT dados FROM configuracao WHERE id = 1').get();
  const antigos = linha ? (JSON.parse(linha.dados as string) as Record<string, number>) : {};
  const valores = Object.fromEntries(Object.entries(VALORES_INICIAIS).map(([campo, v]) => [campo, antigos[campo] ?? v]));
  db.prepare("INSERT INTO impressora (nome, valores) VALUES ('Impressora 1', ?)").run(JSON.stringify(valores));
}

export function abrirBanco(caminho: string): Banco {
  mkdirSync(dirname(caminho), { recursive: true });
  const db = new DatabaseSync(caminho);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  // Tudo ou nada: uma falha no meio não deixa o banco atualizado pela metade.
  db.exec('BEGIN IMMEDIATE');
  try {
    const semImpressoras = !db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'impressora'").get();
    db.exec(ESQUEMA);
    const existe = (tabela: string, coluna: string) =>
      db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(tabela, coluna) !== undefined;
    // A sílica era um campo próprio: quem estava marcado passa a ter a embalagem "saco".
    const copiarSilica = existe('filamento', 'silica') && !existe('filamento', 'embalagem');
    for (const [tabela, coluna, tipo] of COLUNAS_NOVAS) {
      if (!existe(tabela, coluna)) db.exec(`ALTER TABLE ${tabela} ADD COLUMN ${coluna} ${tipo}`);
    }
    // O nome é único dentro do armário: cada armário pode ter a sua "Prateleira 1".
    db.exec(`DROP INDEX IF EXISTS local_unico;
      CREATE UNIQUE INDEX IF NOT EXISTS local_unico_no_armario
      ON local (COALESCE(armario_id, 0), identificacao COLLATE NOCASE) WHERE ativo = 1`);
    if (copiarSilica) db.exec("UPDATE filamento SET embalagem = 'saco' WHERE silica = 1");
    if (semImpressoras) criarPrimeiraImpressora(db);
    db.exec('COMMIT');
  } catch (erro) {
    db.exec('ROLLBACK');
    db.close();
    throw erro;
  }
  return db;
}

/**
 * Executa `fn` por inteiro ou desfaz tudo. `fn` precisa ser síncrona.
 * A biblioteca de login usa a mesma conexão com transações assíncronas:
 * por isso esperamos a dela terminar antes de abrir a nossa.
 */
export async function transacao<T>(db: Banco, fn: () => T): Promise<T> {
  while (db.isTransaction) await proximoCiclo();
  db.exec('BEGIN IMMEDIATE');
  try {
    const resultado = fn();
    db.exec('COMMIT');
    return resultado;
  } catch (erro) {
    db.exec('ROLLBACK');
    throw erro;
  }
}

export const agora = () => new Date().toISOString();

export function auditar(db: Banco, email: string, acao: string, detalhe = '') {
  db.prepare('INSERT INTO auditoria (usuario_email, acao, detalhe, criado_em) VALUES (?, ?, ?, ?)').run(
    email,
    acao,
    detalhe,
    agora(),
  );
}
