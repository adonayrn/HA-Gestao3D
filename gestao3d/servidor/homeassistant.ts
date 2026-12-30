import { randomBytes } from 'node:crypto';
import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, readSync, renameSync, rmSync, statfsSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { ehIpInterno } from '../compartilhado/rede.ts';
import { abrirBanco, auditar, transacao } from './banco.ts';

/** Usuário e grupo `node` da imagem. */
const NODE = 1000;
export const NOME_BANCO = 'gestao3d.sqlite';
const SEGREDO = 'segredo';
const IMPORTACAO = 'importacao.sqlite';
/** Autor na auditoria. */
const AUTOR = 'Home Assistant';

// No Windows, onde rodam os testes, estas opções não existem.
const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0, O_DIRECTORY = 0 } = constants;
const LEITURA = O_RDONLY | O_NOFOLLOW | O_NONBLOCK;

const codigoDe = (erro: unknown) => (erro as NodeJS.ErrnoException | undefined)?.code;
const existe = (caminho: string) => lstatSync(caminho, { throwIfNoEntry: false }) !== undefined;
const incomum = (caminho: string) => new Error(`"${caminho}" não é um arquivo ou uma pasta comum. Remova e inicie de novo.`);
const falhaDeArquivo = (caminho: string, codigo: string) =>
  new Error(`Falha ao usar "${caminho}" (${codigo}). Confira o espaço livre e as permissões e inicie de novo.`);

/** Texto para o Registro: nunca o conteúdo de um arquivo. */
export function mensagemDe(erro: unknown): string {
  const { code, path, syscall } = erro as NodeJS.ErrnoException;
  if (code && syscall) return falhaDeArquivo(path ?? syscall, code).message;
  return erro instanceof Error ? erro.message : String(erro);
}

/** Abre sem seguir links, usa e fecha. O que é conferido no descritor não pode ser trocado depois. */
function comDescritor<T>(caminho: string, opcoes: number, usar: (fd: number) => T): T {
  let fd: number | undefined;
  try {
    fd = openSync(caminho, opcoes);
    return usar(fd);
  } catch (erro) {
    const codigo = codigoDe(erro);
    // Link, pasta no lugar de arquivo (ou o contrário) e soquete.
    if (codigo && ['ELOOP', 'ENOTDIR', 'EISDIR', 'ENXIO'].includes(codigo)) throw incomum(caminho);
    if (codigo && (erro as NodeJS.ErrnoException).syscall) throw falhaDeArquivo(caminho, codigo);
    throw erro;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// ---------- Opções ----------

const EMAIL = 'Opção "E-mail do administrador": informe um e-mail válido, ou deixe vazio.';
const ENDERECO =
  'Opção "Endereço de acesso": use http:// com o IP do Home Assistant na rede interna e a porta, como http://192.168.0.10:3000.';
const LIGADO = (nome: string) => `Opção "${nome}": escolha ligado ou desligado.`;

function enderecoAceito(texto: string) {
  // Sem a porta escrita valeria a 80, e o sistema levaria todos a um endereço que não abre.
  if (!URL.canParse(texto) || !/:\d+\/?$/.test(texto)) return false;
  const u = new URL(texto);
  return u.protocol === 'http:' && ehIpInterno(u.hostname) && u.href === `${u.origin}/`;
}

const Opcoes = z.object({
  admin_email: z.string(EMAIL).trim().toLowerCase().pipe(z.union([z.literal(''), z.email(EMAIL)], EMAIL)).default(''),
  endereco: z.string(ENDERECO).trim().refine(enderecoAceito, ENDERECO),
  segredo: z
    .string()
    .trim()
    .refine((s) => !s || s.length >= 32, 'Opção "Segredo": use 32 caracteres ou mais, ou deixe vazio.')
    .default(''),
  importar_banco: z.boolean(LIGADO('Esperar o banco para importar')).default(false),
});
export type Opcoes = z.infer<typeof Opcoes>;

const OPCOES_MAX_BYTES = 64 * 1024;

export function lerOpcoes(caminho: string): Opcoes {
  let json: unknown;
  try {
    json = comDescritor(caminho, LEITURA, (fd) => {
      const s = fstatSync(fd);
      if (!s.isFile() || s.size > OPCOES_MAX_BYTES) throw incomum(caminho);
      return JSON.parse(readFileSync(fd, 'utf8')) as unknown;
    });
  } catch {
    // O erro original pode trazer um trecho do arquivo, que tem o segredo.
    throw new Error('Não foi possível ler as opções do app. Salve a Configuração e inicie de novo.');
  }
  const lido = Opcoes.safeParse(json);
  if (!lido.success) throw new Error(lido.error.issues.map((i) => i.message).join('\n'));
  return lido.data;
}

// ---------- Rede ----------

/** Endereços que não podem ser de uma impressora: o do Home Assistant e a rede interna do Supervisor, 172.30.32.0/23. */
export const enderecosDoHa = (appUrl: string) => [
  new URL(appUrl).hostname,
  ...[32, 33].flatMap((rede) => Array.from({ length: 256 }, (_, i) => `172.30.${rede}.${i}`)),
];

// ---------- Como root ----------

const bancosEm = (pasta: string) => readdirSync(pasta).filter((n) => /\.sqlite$/i.test(n));

/** Cria as pastas e entrega ao `node` só elas e os arquivos esperados. */
export function prepararPastas(p: { dados: string; copias: string; importar: string }) {
  for (const pasta of [p.dados, p.copias, p.importar]) {
    if (!existe(pasta)) mkdirSync(pasta, { mode: 0o700 });
    comDescritor(pasta, O_RDONLY | O_DIRECTORY | O_NOFOLLOW, (fd) => {
      fchownSync(fd, NODE, NODE);
      fchmodSync(fd, 0o700);
    });
  }
  const esperados = [NOME_BANCO, `${NOME_BANCO}-wal`, `${NOME_BANCO}-shm`, SEGREDO].map((n) => join(p.dados, n));
  if (!existe(join(p.dados, NOME_BANCO))) esperados.push(...bancosEm(p.importar).map((n) => join(p.importar, n)));
  for (const arquivo of esperados.filter(existe)) {
    comDescritor(arquivo, LEITURA, (fd) => {
      const s = fstatSync(fd);
      // Com outro nome para o mesmo arquivo, a troca de dono alcançaria algo fora destas pastas.
      if (!s.isFile() || s.nlink !== 1) throw incomum(arquivo);
      fchownSync(fd, NODE, NODE);
    });
  }
}

/** Passa a ser o usuário `node`, sem volta. */
export function largarRoot() {
  process.setgroups?.([NODE]);
  process.setgid?.(NODE);
  process.setuid?.(NODE);
  const atuais = [process.getuid?.(), process.geteuid?.(), process.getgid?.(), process.getegid?.(), ...(process.getgroups?.() ?? [undefined])];
  if (atuais.some((id) => id !== NODE)) throw new Error('O sistema não conseguiu deixar de ser root e não foi iniciado.');
  process.umask(0o077);
  process.env.HOME = '/home/node';
}

// ---------- Segredo ----------

/** Garante no disco a troca de nome feita na pasta. O Windows não abre pastas assim. */
function sincronizarPasta(pasta: string) {
  if (process.platform !== 'win32') comDescritor(pasta, O_RDONLY | O_DIRECTORY, fsyncSync);
}

/** Arquivo inteiro ou nenhum, mesmo se faltar energia no meio. */
function gravarInteiro(caminho: string, texto: string) {
  const temporario = `${caminho}.novo`;
  rmSync(temporario, { force: true });
  writeFileSync(temporario, texto, { mode: 0o600, flag: 'wx', flush: true });
  renameSync(temporario, caminho);
  sincronizarPasta(dirname(caminho));
}

/** Usa a opção ou o segredo guardado; sem os dois, cria um. O valor nunca vai para o Registro. */
export function resolverSegredo(pastaDados: string, opcao: string): string {
  const caminho = join(pastaDados, SEGREDO);
  const guardado = existe(caminho) ? comDescritor(caminho, LEITURA, (fd) => readFileSync(fd, 'utf8')).trim() : null;
  if (!opcao && guardado !== null) {
    if (guardado.length < 32) throw new Error('O segredo guardado está danificado. Preencha a opção "Segredo" ou restaure um backup.');
    return guardado;
  }
  const segredo = opcao || randomBytes(48).toString('base64url');
  if (segredo !== guardado) gravarInteiro(caminho, segredo);
  if (guardado !== null && segredo !== guardado) console.warn('O segredo mudou: todos precisam entrar de novo.');
  return segredo;
}

// ---------- Importação ----------

const FOLGA_BYTES = 100 * 1024 * 1024;
const ASSINATURA = Buffer.from('SQLite format 3\0');
const TABELAS = [
  'autorizado', 'link_acesso', 'local', 'filamento', 'movimentacao', 'auditoria', 'configuracao', 'copia',
  'user', 'session', 'account', 'verification',
];
const EM_USO = 'Este arquivo é o banco em uso, e não uma cópia. Gere a cópia em Admin > Cópia do banco de dados.';
const invalida = (motivo: string) => new Error(`O arquivo não é uma cópia válida do Gestão 3D: ${motivo}. Nada foi importado.`);

function copiarOrigem(origem: string, destino: string) {
  if (['-wal', '-shm', '-journal'].some((s) => existe(origem + s))) throw new Error(EM_USO);
  comDescritor(origem, LEITURA, (fd) => {
    const antes = fstatSync(fd);
    if (!antes.isFile()) throw incomum(origem);
    const { bavail, bsize } = statfsSync(dirname(destino));
    if (bavail * bsize < antes.size + FOLGA_BYTES) throw new Error('Não há espaço livre para importar o banco. Libere espaço e inicie de novo.');

    const inicio = Buffer.alloc(20);
    readSync(fd, inicio, 0, inicio.length, 0);
    if (!inicio.subarray(0, ASSINATURA.length).equals(ASSINATURA)) throw invalida('não é um banco de dados');
    // Bytes 18 e 19: modo do banco. Em WAL, parte das gravações pode ter ficado em outro arquivo.
    if (inicio[18] === 2 || inicio[19] === 2) throw new Error(EM_USO);
    if (inicio[18] !== 1 || inicio[19] !== 1) throw invalida('o formato do banco é desconhecido');

    let copiados = 0;
    const saida = openSync(destino, 'wx', 0o600);
    try {
      const parte = Buffer.alloc(1024 * 1024);
      for (let n; (n = readSync(fd, parte, 0, parte.length, copiados)) > 0; copiados += n) writeFileSync(saida, parte.subarray(0, n));
    } finally {
      closeSync(saida);
    }
    const depois = fstatSync(fd);
    if (copiados !== antes.size || depois.size !== antes.size || depois.mtimeMs !== antes.mtimeMs) {
      throw new Error('O arquivo ainda está sendo enviado. Aguarde e inicie de novo.');
    }
  });
}

function conferir(caminho: string) {
  const db = new DatabaseSync(caminho, { readOnly: true });
  try {
    // Vem antes de tudo: consultar uma visão ou tabela virtual já executaria o que ela traz.
    if (db.prepare("SELECT 1 FROM pragma_table_list WHERE schema = 'main' AND type <> 'table'").get()) {
      throw invalida('contém itens que não são do sistema');
    }
    if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw invalida('o banco está danificado');
    const tem = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map((l) => l.name));
    const faltam = TABELAS.filter((t) => !tem.has(t));
    if (faltam.length) throw invalida(`falta a tabela ${faltam[0]}`);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw invalida('há registros sem vínculo');
    if (db.prepare('SELECT 1 FROM movimentacao GROUP BY filamento_id HAVING SUM(delta_g) < 0').get()) throw invalida('há filamento com saldo negativo');
  } finally {
    db.close();
  }
}

/** Um gatilho alterado, mesmo com nome oficial, agiria nas próximas gravações. `abrirBanco` recria os do sistema. */
function apagarGatilhos(caminho: string) {
  const db = new DatabaseSync(caminho);
  try {
    for (const { name } of db.prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger'").all()) {
      db.exec(`DROP TRIGGER "${String(name).replaceAll('"', '""')}"`);
    }
  } finally {
    db.close();
  }
}

/** Atualiza a estrutura e retira o que não vale no Home Assistant. Devolve o resumo para o Registro. */
async function ajustar(caminho: string): Promise<string> {
  const db = abrirBanco(caminho);
  try {
    await transacao(db, () => {
      // O destino da cópia aponta para a instalação antiga. Quem já era do Home Assistant só volta a entrar depois de lida a lista, com a mesma conta.
      db.exec('DELETE FROM session; DELETE FROM verification; DELETE FROM link_acesso; DELETE FROM copia; UPDATE usuario_ha SET ativo = 0');
      auditar(db, AUTOR, 'Importou o banco');
    });
    const total = (sql: string) => db.prepare(`SELECT ${sql} AS n`).get()!.n as number;
    return (
      `Banco importado: ${total('(SELECT COUNT(*) FROM filamento)')} rolos, ${total('(SELECT COUNT(*) FROM movimentacao)')} movimentações, ` +
      `${total('(SELECT COUNT(*) FROM peca)')} peças, ${total('(SELECT COUNT(*) FROM autorizado)')} acessos, ` +
      `${total("(SELECT COUNT(*) FROM autorizado WHERE papel = 'admin')")} de administrador, e saldo total de ${total('(SELECT COALESCE(SUM(delta_g), 0) FROM movimentacao)')} g.`
    );
  } finally {
    db.close();
  }
}

/** Traz a cópia feita no Admin, só se ainda não houver banco. Até o último passo, uma falha não deixa nada para trás. */
export async function importarBanco(pastaDados: string, pastaImportar: string, esperar: boolean) {
  const banco = join(pastaDados, NOME_BANCO);
  const [nome, ...outros] = bancosEm(pastaImportar);
  if (existe(banco)) {
    if (nome || esperar) console.warn('Já existe um banco: a importação foi ignorada e nada mudou.');
    return;
  }
  if (existe(`${banco}-wal`) || existe(`${banco}-shm`)) {
    throw new Error('O arquivo do banco sumiu, mas há restos dele em /data. Restaure um backup.');
  }
  if (outros.length) throw new Error('Deixe só um arquivo .sqlite na pasta importar.');
  if (!nome) {
    if (esperar) throw new Error('Coloque a cópia do banco na pasta importar e inicie de novo.');
    return;
  }

  const origem = join(pastaImportar, nome);
  const temporario = join(pastaDados, IMPORTACAO);
  const limpar = () => ['', '-wal', '-shm', '-journal'].forEach((s) => rmSync(temporario + s, { force: true }));
  let resumo: string;
  try {
    limpar();
    copiarOrigem(origem, temporario);
    conferir(temporario);
    apagarGatilhos(temporario);
    resumo = await ajustar(temporario);
    if (existe(`${temporario}-wal`) || existe(`${temporario}-shm`)) throw new Error('A importação não terminou de gravar. Inicie de novo.');
    // O Windows só sincroniza arquivos abertos para gravação.
    comDescritor(temporario, constants.O_RDWR | O_NOFOLLOW, fsyncSync);
    renameSync(temporario, banco);
  } catch (erro) {
    limpar();
    throw codigoDe(erro) === 'ERR_SQLITE_ERROR' ? invalida(`o banco não pôde ser lido (${(erro as Error).message})`) : erro;
  }
  sincronizarPasta(pastaDados);
  console.log(resumo);
  try {
    renameSync(origem, `${origem}.importado`);
  } catch (erro) {
    console.warn(`O banco foi importado, mas o arquivo de origem não pôde ser renomeado (${codigoDe(erro)}). Apague-o da pasta importar.`);
  }
}
