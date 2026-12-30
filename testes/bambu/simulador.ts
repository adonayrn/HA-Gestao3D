import { createServer as criarServidorTcp } from 'node:net';
import { connect, type ConnectionOptions, createServer, type Server, type TLSSocket } from 'node:tls';
import { deflateRawSync } from 'node:zlib';
import type { Relogio } from '../../servidor/bambu/tipos.ts';
import { type Certificado, DA_IMPRESSORA, DA_NUVEM } from './certificados.ts';

/** Impressora simulada: MQTT e FTPS com TLS de verdade, sempre em 127.0.0.1 e em portas livres. */

export const SERIE = '01A00TESTE0001';
export const OUTRA_SERIE = '01A00OUTRA0009';
export const IP = '192.168.1.50';
export const CODIGO = 'cod-local-7391';
export const NUVEM_MQTT = 'us.mqtt.bambulab.com';

const LIMITE_MS = 5000;
/** Espera por condição. O prazo só serve para o teste falhar com um nome claro. */
export async function ate<T>(condicao: () => T | Promise<T>, nome: string): Promise<NonNullable<T>> {
  const fim = performance.now() + LIMITE_MS;
  for (;;) {
    const v = await condicao();
    if (v) return v as NonNullable<T>;
    if (performance.now() > fim) throw new Error(`Não aconteceu: ${nome}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}
/** Deixa terminar o que já está na fila de tarefas do Node, sem esperar tempo de relógio. */
export async function assentar() {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

export class RelogioFalso implements Relogio {
  #agora = Date.now();
  #esperas = new Set<{ fn: () => void; em: number }>();
  agora() {
    return this.#agora;
  }
  esperar(fn: () => void, ms: number) {
    const e = { fn, em: this.#agora + ms };
    this.#esperas.add(e);
    return () => void this.#esperas.delete(e);
  }
  get pendentes() {
    return this.#esperas.size;
  }
  avancar(ms: number) {
    const fim = this.#agora + ms;
    for (;;) {
      const [proxima] = [...this.#esperas].filter((e) => e.em <= fim).sort((a, b) => a.em - b.em);
      if (!proxima) break;
      this.#esperas.delete(proxima);
      this.#agora = Math.max(this.#agora, proxima.em);
      proxima.fn();
    }
    this.#agora = fim;
  }
}

// ---------- MQTT ----------

const campo = (t: string) => {
  const b = Buffer.from(t);
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
};
export function pacote(tipo: number, corpo: Buffer) {
  const tamanho: number[] = [];
  let n = corpo.length;
  do {
    const resto = n & 127;
    n >>= 7;
    tamanho.push(n ? resto | 128 : resto);
  } while (n);
  return Buffer.concat([Buffer.from([tipo, ...tamanho]), corpo]);
}
export const publicacao = (topico: string, texto: string) => pacote(0x30, Buffer.concat([campo(topico), Buffer.from(texto)]));

function lerCampos(b: Buffer, inicio: number) {
  const campos: string[] = [];
  for (let i = inicio; i + 2 <= b.length; ) {
    const n = b.readUInt16BE(i);
    campos.push(b.toString('utf8', i + 2, i + 2 + n));
    i += 2 + n;
  }
  return campos;
}

interface Ligacao {
  canal: TLSSocket;
  bytes: number;
  usuario: string;
  senha: string;
  topicos: string[];
  publicados: { topico: string; texto: string }[];
  /** Tipos de pacote MQTT recebidos, na ordem. */
  tipos: number[];
}

export class Broker {
  servidor: Server;
  ligacoes: Ligacao[] = [];
  porta = 0;
  /** Resposta à conexão e à assinatura. */
  connack = 0;
  suback = 0;
  /** Falso: a impressora recebe o pedido de estado e não responde. */
  responde = true;
  estado: object = {};

  constructor(certificado: Certificado) {
    this.servidor = createServer(certificado, (canal) => this.#atender(canal));
  }
  usar(certificado: Certificado) {
    this.servidor.setSecureContext(certificado);
  }
  get atual() {
    return this.ligacoes.at(-1)!;
  }
  get vivas() {
    return this.ligacoes.filter((l) => !l.canal.destroyed).length;
  }
  get publicados() {
    return this.ligacoes.flatMap((l) => l.publicados);
  }
  get bytes() {
    return this.ligacoes.reduce((n, l) => n + l.bytes, 0);
  }
  /** Envia só o que mudou, como a impressora faz. */
  mandar(print: object) {
    this.mandarBruto(publicacao(this.atual.topicos[0]!, JSON.stringify({ print })));
  }
  mandarBruto(b: Buffer) {
    this.atual.canal.write(b);
  }
  derrubar() {
    this.atual.canal.destroy();
  }

  #atender(canal: TLSSocket) {
    const l: Ligacao = { canal, bytes: 0, usuario: '', senha: '', topicos: [], publicados: [], tipos: [] };
    this.ligacoes.push(l);
    canal.on('error', () => {});
    let falta = Buffer.alloc(0);
    canal.on('data', (d: Buffer) => {
      l.bytes += d.length;
      falta = Buffer.concat([falta, d]);
      while (falta.length >= 2) {
        let [n, i] = [0, 1];
        do n += (falta[i]! & 127) << (7 * (i - 1));
        while (falta[i++]! & 128 && i < falta.length);
        if (falta.length < i + n) return;
        const [tipo, corpo] = [falta[0]! >> 4, falta.subarray(i, i + n)];
        falta = falta.subarray(i + n);
        this.#tratar(l, tipo, corpo);
      }
    });
  }
  #tratar(l: Ligacao, tipo: number, corpo: Buffer) {
    l.tipos.push(tipo);
    if (tipo === 1) {
      [, l.usuario = '', l.senha = ''] = lerCampos(corpo, 10);
      l.canal.write(Buffer.from([0x20, 2, 0, this.connack]));
    } else if (tipo === 8) {
      l.topicos.push(lerCampos(corpo, 2)[0]!);
      l.canal.write(Buffer.from([0x90, 3, corpo[0]!, corpo[1]!, this.suback]));
    } else if (tipo === 3) {
      const n = corpo.readUInt16BE(0);
      l.publicados.push({ topico: corpo.toString('utf8', 2, 2 + n), texto: corpo.toString('utf8', 2 + n) });
      if (this.responde) this.mandar(this.estado);
    } else if (tipo === 12) l.canal.write(Buffer.from([0xd0, 0]));
  }
}

// ---------- FTPS ----------

export class Arquivos {
  servidor: Server;
  porta = 0;
  comandos: string[] = [];
  /** Só o que está aqui pode ser baixado. */
  itens = new Map<string, Buffer>();
  bytes = 0;
  /** Canal de dados: certificado próprio e, se for o mesmo aparelho, a sessão do canal principal. */
  dados: { certificado: Certificado; mesmaSessao: boolean } = { certificado: DA_IMPRESSORA, mesmaSessao: true };
  retomadas: boolean[] = [];
  /** Substitui a resposta do PASV. */
  passivo: ((porta: number) => string) | null = null;
  codigo = CODIGO;
  /** Assume o envio do arquivo: o canal de dados fica aberto até o teste decidir. */
  aoBaixar: ((t: TLSSocket) => void) | null = null;
  #abertos = new Set<TLSSocket | Server>();

  constructor() {
    this.servidor = createServer({ ...DA_IMPRESSORA, maxVersion: 'TLSv1.2' }, (s) => this.#atender(s));
  }
  usar(certificado: Certificado) {
    this.servidor.setSecureContext({ ...certificado, maxVersion: 'TLSv1.2' });
  }
  fechar() {
    for (const s of this.#abertos) if ('destroy' in s) s.destroy();
      else s.close();
  }

  #atender(s: TLSSocket) {
    let transferencia: Promise<TLSSocket>;
    this.#abertos.add(s);
    s.on('error', () => {});
    s.write('220-Bem-vindo\r\n220 pronto\r\n');
    const abrirPassivo = () => {
      const { certificado, mesmaSessao } = this.dados;
      const servidor = createServer({ ...certificado, maxVersion: 'TLSv1.2', ...(mesmaSessao && { ticketKeys: this.servidor.getTicketKeys() }) });
      this.#abertos.add(servidor);
      servidor.on('tlsClientError', () => {});
      transferencia = new Promise((ok) => {
        servidor.once('secureConnection', (t) => {
          this.retomadas.push(t.isSessionReused());
          this.#abertos.add(t);
          t.on('error', () => {});
          servidor.close();
          ok(t);
        });
      });
      servidor.listen(0, '127.0.0.1', () => {
        const { port } = servidor.address() as { port: number };
        // O IP anunciado é falso: quem confiar nele não chega aqui.
        s.write(this.passivo?.(port) ?? `227 ok (9,9,9,9,${port >> 8},${port & 255})\r\n`);
      });
    };
    const enviar = async (conteudo: Buffer | undefined, assumir?: Arquivos['aoBaixar']) => {
      if (!conteudo) return void s.write('550 nao existe\r\n');
      s.write('150 vai\r\n');
      const t = await transferencia;
      t.once('close', () => s.write('226 fim\r\n'));
      if (assumir) assumir(t);
      else t.end(conteudo);
    };
    s.on('data', (d: Buffer) => {
      this.bytes += d.length;
      for (const linha of d.toString().split('\r\n').filter(Boolean)) {
        this.comandos.push(linha);
        const [comando, argumento = ''] = [linha.slice(0, 4), linha.slice(5)];
        if (comando === 'USER') s.write('331 senha\r\n');
        else if (comando === 'PASS') s.write(argumento === this.codigo ? '230 ok\r\n' : '530 nao\r\n');
        else if (comando === 'PASV') abrirPassivo();
        else if (comando === 'NLST') {
          const nomes = [...this.itens.keys()].filter((n) => n.slice(0, n.lastIndexOf('/') + 1) === argumento);
          void enviar(Buffer.from(nomes.map((n) => `${n}\r\n`).join('')));
        } else if (comando === 'RETR') void enviar(this.itens.get(argumento), this.aoBaixar);
        else s.write('200 ok\r\n');
      }
    });
  }
}

// ---------- Rede ----------

const ouvir = (s: { listen(porta: number, host: string, fn: () => void): unknown; address(): unknown }) =>
  new Promise<number>((ok) => s.listen(0, '127.0.0.1', () => ok((s.address() as { port: number }).port)));

export interface Simulador {
  mqtt: Broker;
  nuvem: Broker;
  arquivos: Arquivos;
  /** Pedidos de conexão, com o destino que o sistema escolheu. */
  pedidos: { host: string; porta: number; em: number }[];
  /** Soquetes do sistema com a porta MQTT. */
  clientes: TLSSocket[];
  /** Verdadeiro: a rede cai antes da negociação. */
  foraDoAr: boolean;
  /** Altera o soquete do canal de dados antes de o sistema o conferir. */
  aoAbrirDados: ((s: TLSSocket) => void) | null;
  /** O sistema aceita o certificado da nuvem simulada. Falso: autoridade desconhecida. */
  nuvemConfiavel: boolean;
  conectarTls(o: ConnectionOptions): TLSSocket;
  fechar(): Promise<void>;
}

export async function criarSimulador(relogio: Relogio): Promise<Simulador> {
  const [mqtt, nuvem, arquivos] = [new Broker(DA_IMPRESSORA), new Broker(DA_NUVEM), new Arquivos()];
  const mudo = criarServidorTcp((s) => s.destroy());
  const portaMuda = await ouvir(mudo);
  mqtt.porta = await ouvir(mqtt.servidor);
  nuvem.porta = await ouvir(nuvem.servidor);
  arquivos.porta = await ouvir(arquivos.servidor);
  const servidores = [mqtt.servidor, nuvem.servidor, arquivos.servidor];
  for (const s of servidores) s.on('tlsClientError', () => {});
  const abertos = new Set<TLSSocket>();
  const sim: Simulador = {
    mqtt, nuvem, arquivos, pedidos: [], clientes: [], foraDoAr: false, aoAbrirDados: null, nuvemConfiavel: true,
    conectarTls(o) {
      const [host, porta] = [String(o.host), Number(o.port)];
      sim.pedidos.push({ host, porta, em: relogio.agora() });
      const daNuvem = host === NUVEM_MQTT && porta === 8883;
      if (!daNuvem && host !== IP) throw new Error('Destino que não existe na rede simulada.');
      const destino = sim.foraDoAr ? portaMuda : daNuvem ? nuvem.porta : porta === 8883 ? mqtt.porta : porta === 990 ? arquivos.porta : porta;
      // Só o destino muda. As opções de segurança são as que o sistema pediu.
      const s = connect({ ...o, host: '127.0.0.1', port: destino, ...(daNuvem && sim.nuvemConfiavel && { ca: DA_NUVEM.cert }) });
      abertos.add(s);
      s.once('close', () => abertos.delete(s));
      if (porta === 8883) sim.clientes.push(s);
      else if (porta !== 990) sim.aoAbrirDados?.(s);
      return s;
    },
    async fechar() {
      for (const s of abertos) s.destroy();
      for (const l of [...mqtt.ligacoes, ...nuvem.ligacoes]) l.canal.destroy();
      arquivos.fechar();
      await Promise.all([mudo, ...servidores].map((s) => new Promise((ok) => s.close(ok))));
    },
  };
  return sim;
}

// ---------- Arquivo .3mf ----------

export function zip(itens: Record<string, string | Buffer>, metodo: 0 | 8 = 8) {
  const [locais, indice]: [Buffer[], Buffer[]] = [[], []];
  let inicio = 0;
  for (const [nome, conteudo] of Object.entries(itens)) {
    const [n, aberto] = [Buffer.from(nome), Buffer.from(conteudo)];
    const dados = metodo ? deflateRawSync(aberto) : aberto;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(metodo, 8);
    local.writeUInt32LE(dados.length, 18);
    local.writeUInt32LE(aberto.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(metodo, 10);
    central.writeUInt32LE(dados.length, 20);
    central.writeUInt32LE(aberto.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(inicio, 42);
    locais.push(local, n, dados);
    indice.push(central, n);
    inicio += 30 + n.length + dados.length;
  }
  const central = Buffer.concat(indice);
  const fim = Buffer.alloc(22);
  fim.writeUInt32LE(0x06054b50, 0);
  fim.writeUInt16LE(indice.length / 2, 8);
  fim.writeUInt16LE(indice.length / 2, 10);
  fim.writeUInt32LE(central.length, 12);
  fim.writeUInt32LE(inicio, 16);
  return Buffer.concat([...locais, central, fim]);
}
export interface FilamentoFatiado {
  id: number;
  tipo?: string;
  cor?: string;
  gramas: number | string;
}
export const placa = (numero: number, segundos: number, filamentos: FilamentoFatiado[]) =>
  `<plate>\n<metadata key="index" value="${numero}"/>\n<metadata key="prediction" value="${segundos}"/>\n${filamentos
    .map((f) => `<filament id="${f.id}" tray_info_idx="GFA00" type="${f.tipo ?? 'PLA'}" color="${f.cor ?? '#FA0000'}" used_m="1.00" used_g="${f.gramas}"/>`)
    .join('\n')}\n</plate>`;
export const fatiado = (...placas: string[]) =>
  zip({ 'Metadata/slice_info.config': `<?xml version="1.0"?>\n<config>\n${placas.join('\n')}\n</config>` });
/** `buffer` de um Buffer pequeno é maior que ele: aqui sai só o conteúdo. */
export const soltar = (b: Buffer) => new Uint8Array(b).buffer;
