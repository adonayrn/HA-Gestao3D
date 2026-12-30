import type { TLSSocket } from 'node:tls';
import { lerFatiamento } from './fatiamento.ts';
import { abrirTls, criarAcumulador, type Dependencias, type Leitura, type PesoImpressao } from './tipos.ts';

const CONTROLE_MAX = 8 * 1024;
const LISTA_MAX = 1024 * 1024;
const NOMES_MAX = 5000;
const ARQUIVO_MAX = 80 * 1024 * 1024;
const RESPOSTA_MS = 10_000;
const PARADA_MS = 15_000;
const TOTAL_MS = 5 * 60_000;

/** Só IPv4 de rede privada, e nunca o próprio computador. */
export function ipAceito(ip: string, proprios: string[]): boolean {
  const partes = ip.split('.');
  if (partes.length !== 4 || !partes.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255)) return false;
  const [a, b] = partes.map(Number) as [number, number];
  const privado = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  return privado && !proprios.includes(ip);
}

/** A mensagem é fixa e pode ir para a tela: nunca traz a resposta do aparelho, o IP nem a série. */
export class ErroAparelho extends Error {
  tipo: 'outro_aparelho' | 'certificado' | 'rede';
  digital?: string;
  constructor(tipo: ErroAparelho['tipo'], mensagem: string, digital?: string) {
    super(mensagem);
    this.tipo = tipo;
    this.digital = digital;
  }
}
export const SEM_RESPOSTA = 'A impressora não respondeu.';
const falhaDeRede = (mensagem = SEM_RESPOSTA) => new ErroAparelho('rede', mensagem);

/** Digital vazia: ainda não guardada. */
export interface Alvo {
  ip: string;
  serie: string;
  digital: string;
}

/** Confere se o certificado é da impressora. O nome vem primeiro: o roteador pode ter dado o IP a outro aparelho. */
function conferir(s: TLSSocket, a: Alvo) {
  const { subject, fingerprint256 } = s.getPeerCertificate();
  if (subject?.CN !== a.serie || !fingerprint256) {
    throw new ErroAparelho('outro_aparelho', 'O aparelho neste IP não é esta impressora. O código não foi enviado.');
  }
  if (a.digital && a.digital !== fingerprint256) {
    throw new ErroAparelho('certificado', 'O certificado mudou. O código não foi enviado.', fingerprint256);
  }
  return fingerprint256;
}

/** Só devolve o canal depois de conferir o certificado. Nada é escrito antes disso. */
export async function conectarLocal(d: Dependencias, a: Alvo, porta: 8883 | 990): Promise<{ canal: TLSSocket; digital: string }> {
  if (!ipAceito(a.ip, d.enderecosProprios())) throw falhaDeRede();
  // O certificado é da própria Bambu, fora da lista do sistema: por isso a conferência é nossa.
  const canal = await abrirTls(d, { host: a.ip, port: porta, rejectUnauthorized: false, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' }).catch(() => {
    throw falhaDeRede();
  });
  try {
    return { canal, digital: conferir(canal, a) };
  } catch (e) {
    canal.destroy();
    throw e;
  }
}

/** Únicos comandos enviados: entrar, listar e baixar. */
const COMANDOS = ['USER', 'PASS', 'PBSZ', 'PROT', 'TYPE', 'PASV', 'NLST', 'RETR'] as const;
type Comando = (typeof COMANDOS)[number];

async function abrirArquivos(d: Dependencias, a: Alvo, codigo: string) {
  // Sem a digital fixada pelo MQTT, o código não vai para esta porta.
  if (!a.digital) throw falhaDeRede('O certificado da impressora ainda não foi conferido.');
  const { canal: s } = await conectarLocal(d, a, 990).catch((e: unknown) => {
    if (e instanceof ErroAparelho && e.tipo === 'certificado') {
      e.message = 'O certificado dos arquivos é diferente do certificado da impressora. O código não foi enviado.';
    }
    throw e;
  });
  const cancelarTotal = d.relogio.esperar(() => s.destroy(), TOTAL_MS);
  let recebido = '';
  let avisar = () => {};
  s.on('data', (parte: Buffer) => {
    recebido += parte.toString();
    if (recebido.length > CONTROLE_MAX) s.destroy();
    avisar();
  });
  s.on('close', () => {
    cancelarTotal();
    avisar();
  });

  const resposta = () =>
    new Promise<string>((ok, falha) => {
      const terminar = (fn: () => void) => {
        cancelar();
        avisar = () => {};
        fn();
      };
      const cancelar = d.relogio.esperar(() => {
        s.destroy();
        terminar(() => falha(falhaDeRede('Os arquivos da impressora não responderam.')));
      }, RESPOSTA_MS);
      avisar = () => {
        const m = /^\d{3} .*\r?\n/m.exec(recebido);
        if (m) {
          recebido = recebido.slice(m.index + m[0].length);
          terminar(() => ok(m[0].trim()));
        } else if (s.destroyed) terminar(() => falha(falhaDeRede('A impressora encerrou o acesso aos arquivos.')));
      };
      avisar();
    });
  const enviar = async (comando: Comando, argumento: string, aceitos: string) => {
    if (!COMANDOS.includes(comando) || /[\r\n\0]/.test(argumento)) throw falhaDeRede('Pedido de arquivo inválido.');
    s.write(argumento ? `${comando} ${argumento}\r\n` : `${comando}\r\n`);
    const r = await resposta();
    if (!aceitos.includes(r[0]!)) {
      throw falhaDeRede(comando === 'PASS' ? 'A impressora não aceitou o código para abrir os arquivos.' : 'A impressora recusou o pedido de arquivo.');
    }
    return r;
  };

  const receber = async (comando: 'NLST' | 'RETR', caminho: string, limite: number) => {
    const p = /\((?:\d{1,3},){4}(\d{1,3}),(\d{1,3})\)/.exec(await enviar('PASV', '', '2'));
    const porta = p ? Number(p[1]) * 256 + Number(p[2]) : 0;
    if (porta < 1024 || porta > 65535) throw falhaDeRede('A impressora respondeu algo inesperado ao abrir o arquivo.');
    // O IP da resposta é ignorado: a conexão vai sempre para o aparelho já conferido.
    const abrindo = abrirTls(d, {
      host: a.ip, port: porta, rejectUnauthorized: false, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', session: s.getSession(),
    });
    abrindo.catch(() => {});
    try {
      await enviar(comando, caminho, '1');
    } catch (e) {
      void abrindo.then((c) => c.destroy(), () => {});
      throw e;
    }
    let canal: TLSSocket | undefined;
    try {
      const aberto = (canal = await abrindo);
      if (s.destroyed) throw falhaDeRede('A transferência do arquivo passou do tempo.');
      // O prazo total fecha o canal principal: o dos dados cai junto, mesmo que ainda goteje.
      s.once('close', () => aberto.destroy());
      // Sem certificado, só a sessão retomada prova que é o mesmo aparelho: ela exige o segredo do canal já conferido.
      if (Object.keys(canal.getPeerCertificate()).length || !canal.isSessionReused()) conferir(canal, a);
      const dados = await baixar(d, canal, limite);
      canal.destroy();
      if ((await resposta())[0] !== '2') throw falhaDeRede('A transferência do arquivo falhou.');
      return dados;
    } catch (e) {
      canal?.destroy();
      // A resposta desta transferência ficou pelo caminho e seria lida como a da próxima: encerra tudo.
      s.destroy();
      if (e instanceof ErroAparelho && e.tipo === 'rede') throw e;
      // Aqui o código já foi enviado, mas só ao canal principal, que estava conferido.
      throw falhaDeRede(e instanceof ErroAparelho ? 'A transferência veio de outro aparelho e foi recusada.' : 'A impressora não abriu a transferência.');
    }
  };

  try {
    await resposta();
    await enviar('USER', 'bblp', '23');
    await enviar('PASS', codigo, '2');
    await enviar('PBSZ', '0', '2');
    await enviar('PROT', 'P', '2');
    await enviar('TYPE', 'I', '2');
  } catch (e) {
    s.destroy();
    throw e;
  }
  return { receber, fechar: () => s.destroy(), encerrado: () => s.destroyed };
}

function baixar(d: Dependencias, canal: TLSSocket, limite: number) {
  return new Promise<Uint8Array<ArrayBuffer>>((ok, falha) => {
    const partes = criarAcumulador();
    let total = 0;
    let ultimo = d.relogio.agora();
    let cancelar = () => {};
    let acabou = false;
    const terminar = (erro?: ErroAparelho) => {
      if (acabou) return;
      acabou = true;
      cancelar();
      if (erro) {
        canal.destroy();
        return falha(erro);
      }
      ok(new Uint8Array(partes.tudo()));
    };
    const vigiar = (ms: number) => {
      cancelar = d.relogio.esperar(() => {
        const falta = ultimo + PARADA_MS - d.relogio.agora();
        if (falta <= 0) terminar(falhaDeRede('A transferência do arquivo parou.'));
        else vigiar(falta);
      }, ms);
    };
    vigiar(PARADA_MS);
    canal.on('data', (p: Buffer) => {
      ultimo = d.relogio.agora();
      total += p.length;
      if (total > limite) return terminar(falhaDeRede('O arquivo da impressão é grande demais.'));
      partes.somar(p);
    });
    canal.once('end', () => terminar());
    canal.once('error', () => terminar(falhaDeRede('A transferência do arquivo falhou.')));
    // Fim sem despedida: quem chama ainda confere a resposta do canal principal.
    canal.once('close', () => terminar());
    if (canal.destroyed) terminar(falhaDeRede('A transferência do arquivo falhou.'));
  });
}

type Arquivos = Awaited<ReturnType<typeof abrirArquivos>>;

/** Caminhos dos .3mf guardados na impressora. */
async function listar(ftp: Arquivos) {
  const nomes: string[] = [];
  let falhas = 0;
  let ultima: unknown;
  for (const pasta of ['/cache/', '/']) {
    try {
      const linhas = new TextDecoder().decode(await ftp.receber('NLST', pasta, LISTA_MAX)).split(/\r?\n/, NOMES_MAX);
      nomes.push(...linhas.filter((l) => l.endsWith('.3mf')).map((l) => pasta + l.split('/').at(-1)!));
    } catch (e) {
      // Uma das pastas pode não existir.
      if (ftp.encerrado()) throw e;
      falhas++;
      ultima = e;
    }
  }
  if (falhas === 2) throw ultima;
  return nomes;
}

let vez: Promise<unknown> = Promise.resolve();
/** Um .3mf por vez no servidor inteiro: cada um pode ocupar 80 MB na memória. */
export function umPorVez<T>(fn: () => Promise<T>): Promise<T> {
  const r = vez.then(fn);
  vez = r.catch(() => {});
  return r;
}

/** Chame dentro de `umPorVez`. Nulo: o arquivo não está na impressora ou não traz o peso desta placa. */
export async function lerPesoLocal(d: Dependencias, a: Alvo, codigo: string, l: Pick<Leitura, 'nome' | 'placa'>): Promise<PesoImpressao | null> {
  const ftp = await abrirArquivos(d, a, codigo);
  try {
    // A impressora troca "/" por "_" no nome do arquivo.
    const base = l.nome.replaceAll('/', '_');
    const alvo = base && (await listar(ftp)).find((n) => [`${base}.3mf`, `${base}.gcode.3mf`].includes(n.split('/').at(-1)!));
    return alvo ? await lerFatiamento((await ftp.receber('RETR', alvo, ARQUIVO_MAX)).buffer, l.placa) : null;
  } finally {
    ftp.fechar();
  }
}

/** Quantas impressões há guardadas. Usado só para testar o acesso. */
export async function testarArquivos(d: Dependencias, a: Alvo, codigo: string): Promise<number> {
  const ftp = await abrirArquivos(d, a, codigo);
  try {
    return (await listar(ftp)).length;
  } finally {
    ftp.fechar();
  }
}
