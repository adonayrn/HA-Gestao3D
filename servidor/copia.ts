import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import type { Copia } from '../compartilhado/respostas.ts';
import { agora, auditar, type Banco, ErroNegocio, transacao } from './banco.ts';
import type { Autor } from './estoque.ts';

/** Pasta criada dentro do OneDrive ou do Google Drive. */
const SUBPASTA = 'Gestao3D';
/** Só arquivos com este nome são apagados na limpeza. */
const NOME = /^gestao3d-\d{4}-\d{2}-\d{2}-\d{6}\.sqlite$/;
const VERIFICAR_MS = 15 * 60_000;
const SEMANA_MS = 7 * 24 * 60 * 60_000;

export const DadosCopia = z
  .object({
    destino: z.enum(['local', 'onedrive', 'google']),
    /** Usada só no destino "local". Nos outros, o sistema encontra a pasta. */
    pasta: z.string().trim().max(400).default(''),
    frequencia: z.enum(['dia', 'semana', 'manual']),
    manter: z.number().int().min(1).max(90),
  })
  .refine((d) => d.destino !== 'local' || d.pasta, { message: 'Informe a pasta da cópia.', path: ['pasta'] });
type DadosCopia = z.infer<typeof DadosCopia>;

interface Estado {
  /** Última cópia que deu certo. */
  ultimaEm?: string;
  arquivo?: string;
  bytes?: number;
  /** Motivo da falha mais recente. Some quando uma cópia dá certo. */
  erro?: string;
}

function ler(db: Banco): { config: DadosCopia | null; estado: Estado } {
  const linha = db.prepare('SELECT config, estado FROM copia WHERE id = 1').get();
  if (!linha) return { config: null, estado: {} };
  return { config: JSON.parse(linha.config as string) as DadosCopia, estado: JSON.parse(linha.estado as string) as Estado };
}
const gravarEstado = (db: Banco, estado: Estado) =>
  transacao(db, () => void db.prepare('UPDATE copia SET estado = ? WHERE id = 1').run(JSON.stringify(estado)));

const ehPasta = (caminho: string) =>
  stat(caminho).then(
    (s) => s.isDirectory(),
    () => false,
  );
async function primeiraPasta(caminhos: (string | undefined)[]) {
  const existe = await Promise.all(caminhos.map((c) => (c ? ehPasta(c) : false)));
  return caminhos.find((_, i) => existe[i]) ?? null;
}

/** Pastas que o OneDrive e o Google Drive para computador sincronizam. */
async function acharNuvens() {
  const casa = homedir();
  const nomes = ['Meu Drive', 'My Drive'];
  // No Windows, o Google Drive cria uma unidade própria, em geral G:.
  const unidades = process.platform === 'win32' ? [...'GHIJKLMNOPQRSTUVWXYZDEF'].map((l) => `${l}:\\`) : [];
  const [onedrive, google] = await Promise.all([
    primeiraPasta([process.env.OneDrive, process.env.OneDriveConsumer, process.env.OneDriveCommercial]),
    primeiraPasta([...unidades, casa].flatMap((base) => nomes.map((n) => join(base, n))).concat(join(casa, 'Google Drive'))),
  ]);
  return { onedrive, google };
}

const dentroDe = (pasta: string, base: string) => {
  const r = relative(base, pasta);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
};

/** No Home Assistant há uma pasta só, preparada pelo início do app. */
async function resolverPastaHa(d: DadosCopia, pastaHa: string): Promise<string> {
  if (d.destino !== 'local' || d.pasta !== pastaHa) {
    throw new ErroNegocio(`No Home Assistant, a cópia fica em ${pastaHa}. Informe esta pasta.`);
  }
  const real = await realpath(pastaHa).catch(() => null);
  if (real !== pastaHa || !(await ehPasta(pastaHa))) throw new ErroNegocio('A pasta de cópias não está disponível. Reinicie o app.');
  return pastaHa;
}

/** Pasta de destino, já conferida. */
async function resolverPasta(db: Banco, d: DadosCopia, pastaHa?: string): Promise<string> {
  if (pastaHa) return resolverPastaHa(d, pastaHa);
  if (d.destino !== 'local') {
    const base = (await acharNuvens())[d.destino];
    const nome = d.destino === 'onedrive' ? 'OneDrive' : 'Google Drive';
    if (!base) throw new ErroNegocio(`${nome} não encontrado. Instale o programa neste computador e entre na sua conta.`);
    const pasta = join(base, SUBPASTA);
    await mkdir(pasta, { recursive: true });
    return pasta;
  }
  // Um endereço de rede faria o servidor se identificar em outro computador.
  if (/^[\\/]{2}/.test(d.pasta)) throw new ErroNegocio('Pastas de rede não são aceitas. Use uma pasta deste computador.');
  if (!isAbsolute(d.pasta)) throw new ErroNegocio('Informe o caminho completo, como D:\\Copias\\Gestao3D.');
  if (!(await ehPasta(d.pasta))) throw new ErroNegocio('Pasta não encontrada. Crie a pasta antes de escolher.');
  const pasta = await realpath(d.pasta);
  if (/^[\\/]{2}/.test(pasta)) throw new ErroNegocio('Pastas de rede não são aceitas. Use uma pasta deste computador.');
  if (pasta === (await realpath(dirname(db.location()!)))) {
    throw new ErroNegocio('Escolha outra pasta: nesta já fica o banco em uso.');
  }
  // O conteúdo destas pastas é entregue pela internet, sem login.
  for (const publica of ['dist', 'public']) {
    const base = await realpath(resolve(publica)).catch(() => resolve(publica));
    if (dentroDe(pasta, base)) throw new ErroNegocio('Escolha outra pasta: os arquivos desta ficam visíveis sem login.');
  }
  return pasta;
}

/** `pastaHa`, aqui e nas funções abaixo: a única pasta aceita no Home Assistant. Ausente nos outros casos. */
export async function lerCopia(db: Banco, pastaHa?: string): Promise<Copia> {
  const { config, estado } = ler(db);
  if (pastaHa) return { config, estado, onedrive: null, google: null, homeAssistant: { pasta: pastaHa } };
  const nuvens = await acharNuvens();
  const pastaDe = (base: string | null) => base && join(base, SUBPASTA);
  return { config, estado, onedrive: pastaDe(nuvens.onedrive), google: pastaDe(nuvens.google) };
}

const DESTINOS = { local: 'Este computador', onedrive: 'OneDrive', google: 'Google Drive' };

/** Guarda a escolha. Se a cópia for automática e estiver vencida, a primeira sai na hora. */
export async function salvarCopia(db: Banco, autor: Autor, d: DadosCopia, pastaHa?: string) {
  const pasta = await resolverPasta(db, d, pastaHa);
  await transacao(db, () => {
    const antes = ler(db);
    const mesmoLugar = antes.config?.destino === d.destino && antes.config.pasta === d.pasta;
    db.prepare(
      `INSERT INTO copia (id, config, estado) VALUES (1, ?, ?)
       ON CONFLICT (id) DO UPDATE SET config = excluded.config, estado = excluded.estado`,
    ).run(JSON.stringify(d), JSON.stringify(mesmoLugar ? antes.estado : {}));
    auditar(db, autor.email, 'Alterou a cópia do banco', `${pastaHa ? 'Home Assistant' : DESTINOS[d.destino]}: ${pasta}`);
  });
  await copiarSeVencida(db, undefined, pastaHa);
}

/** Copia o banco em uso para um arquivo só, sem as sessões abertas, os links de senha e as chaves do Google. */
async function gerarArquivo(db: Banco, destino: string) {
  // Conexão própria: a cópia nunca inclui uma gravação ainda não concluída.
  const origem = new DatabaseSync(db.location()!, { readOnly: true });
  try {
    await backup(origem, destino, { rate: 500 });
  } finally {
    origem.close();
  }
  const copia = new DatabaseSync(destino);
  try {
    // secure_delete apaga também o conteúdo, e não só a referência a ele.
    copia.exec(`PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON;
      DELETE FROM session; DELETE FROM verification; DELETE FROM link_acesso;
      UPDATE account SET accessToken = NULL, refreshToken = NULL, idToken = NULL;`);
    const { quick_check: resultado } = copia.prepare('PRAGMA quick_check(1)').get() as { quick_check: string };
    if (resultado !== 'ok') throw new Error(`Cópia com defeito: ${resultado}`);
  } finally {
    copia.close();
  }
}

function motivo(erro: unknown) {
  if (erro instanceof ErroNegocio) return erro.message;
  const codigo = (erro as NodeJS.ErrnoException).code;
  if (codigo === 'ENOSPC') return 'Não há espaço livre para a cópia.';
  if (codigo === 'EACCES' || codigo === 'EPERM') return 'O sistema não tem permissão para gravar nesta pasta.';
  console.error('Falha na cópia do banco:', erro);
  return 'Não foi possível copiar o banco. Confira se a pasta está disponível.';
}

async function apagarAntigas(pasta: string, manter: number) {
  const nomes = (await readdir(pasta)).filter((n) => NOME.test(n)).sort();
  for (const n of nomes.slice(0, -manter)) await rm(join(pasta, n), { force: true });
}

const emAndamento = new WeakSet<Banco>();

async function copiar(db: Banco, pastaHa?: string) {
  const { config, estado } = ler(db);
  if (!config) throw new ErroNegocio('Escolha e salve o destino da cópia antes.');
  if (emAndamento.has(db)) throw new ErroNegocio('Já há uma cópia em andamento. Aguarde ela terminar.', 409);
  emAndamento.add(db);
  // Preparada ao lado do banco: na pasta da nuvem só entra o arquivo pronto.
  const temporario = `${db.location()!}.copia`;
  const limpar = () => Promise.all(['', '-wal', '-shm', '-journal'].map((s) => rm(temporario + s, { force: true })));
  try {
    const pasta = await resolverPasta(db, config, pastaHa);
    await limpar();
    await gerarArquivo(db, temporario);
    const momento = new Date();
    const local = new Date(momento.getTime() - momento.getTimezoneOffset() * 60_000).toISOString();
    const arquivo = `gestao3d-${local.slice(0, 10)}-${local.slice(11, 19).replaceAll(':', '')}.sqlite`;
    const final = join(pasta, arquivo);
    try {
      await copyFile(temporario, `${final}.parte`, constants.COPYFILE_FICLONE);
      await rename(`${final}.parte`, final);
    } catch (erro) {
      await rm(`${final}.parte`, { force: true }).catch(() => undefined);
      throw erro;
    }
    const { size: bytes } = await stat(final);
    await gravarEstado(db, { ultimaEm: agora(), arquivo, bytes });
    // A cópia nova já está guardada: não conseguir apagar as antigas não é uma falha dela.
    await apagarAntigas(pasta, config.manter).catch((erro: unknown) => console.error('Cópias antigas não apagadas:', erro));
    return arquivo;
  } catch (erro) {
    const mensagem = motivo(erro);
    await gravarEstado(db, { ...estado, erro: mensagem });
    throw new ErroNegocio(mensagem);
  } finally {
    await limpar().catch(() => undefined);
    emAndamento.delete(db);
  }
}

export async function copiarAgora(db: Banco, autor: Autor, pastaHa?: string) {
  const arquivo = await copiar(db, pastaHa);
  await transacao(db, () => auditar(db, autor.email, 'Copiou o banco', arquivo));
}

const diaDe = (d: Date) => d.toLocaleDateString('sv');

export async function copiarSeVencida(db: Banco, hoje = new Date(), pastaHa?: string) {
  const { config, estado } = ler(db);
  if (!config || config.frequencia === 'manual' || emAndamento.has(db)) return;
  if (estado.ultimaEm) {
    const ultima = new Date(estado.ultimaEm);
    const vencida =
      config.frequencia === 'dia' ? diaDe(ultima) < diaDe(hoje) : hoje.getTime() - ultima.getTime() >= SEMANA_MS;
    if (!vencida) return;
  }
  // A falha fica guardada e aparece no Admin.
  await copiar(db, pastaHa).catch(() => undefined);
}

/** Confere de tempos em tempos, e ao ligar, se está na hora da cópia. Devolve a função que encerra. */
export function agendarCopias(db: Banco, pastaHa?: string) {
  const conferir = () => void copiarSeVencida(db, undefined, pastaHa).catch((erro: unknown) => console.error('Agenda da cópia:', erro));
  conferir();
  const relogio = setInterval(conferir, VERIFICAR_MS);
  return () => clearInterval(relogio);
}
