import { networkInterfaces } from 'node:os';
import { connect, type ConnectionOptions, type TLSSocket } from 'node:tls';
import type { AoVivo, EspacoAms, EstadoImpressora, ItemTeste, ModoConexao, ResultadoTeste } from '../../compartilhado/respostas.ts';

export type { AoVivo, EspacoAms, ItemTeste as Item, ModoConexao as Modo, ResultadoTeste };
/** Único formato que sai de `servidor/bambu`. */
export type Estado = EstadoImpressora;
export type Situacao = Estado['situacao'];
/** Estado com os campos de uso interno. */
export interface Leitura extends Estado {
  subtaskId: string;
  placa: number | null;
  mapa: number[] | null;
}

/** Peso de um filamento, como veio do arquivo ou da nuvem. */
export interface Peso {
  indice: number;
  material: string;
  corHex: string;
  gramas: number;
  posicaoAms?: number;
}
export interface PesoImpressao {
  filamentos: Peso[];
  tempoMin: number | null;
}
export interface FilamentoPrevisto {
  indice: number;
  material: string;
  corHex: string;
  gramas: number;
  espaco: number | null;
  externo: boolean;
  achadoPelaCor: boolean;
}

export type Conexao = AoVivo['conexao'];

/**
 * Junta os pedaços que chegam da rede em um espaço que dobra de tamanho.
 * Pedaços muito pequenos não multiplicam o trabalho nem a memória.
 */
export function criarAcumulador() {
  let espaco = Buffer.alloc(16 * 1024);
  let usado = 0;
  return {
    /** Vale só até a próxima chamada. */
    tudo: () => espaco.subarray(0, usado),
    somar(p: Uint8Array) {
      if (usado + p.length > espaco.length) {
        const maior = Buffer.alloc(Math.max(espaco.length * 2, usado + p.length));
        maior.set(espaco.subarray(0, usado));
        espaco = maior;
      }
      espaco.set(p, usado);
      usado += p.length;
    },
    /** Tira o começo, já tratado. */
    descartar(n: number) {
      espaco.copyWithin(0, n, usado);
      usado -= n;
    },
  };
}

export interface Relogio {
  agora(): number;
  /** Devolve a função que cancela a espera. */
  esperar(fn: () => void, ms: number): () => void;
}
/** Única porta para a rede e o tempo: os testes trocam por simulados. */
export interface Dependencias {
  conectarTls: (o: ConnectionOptions) => TLSSocket;
  buscar: typeof fetch;
  relogio: Relogio;
  enderecosProprios: () => string[];
}
export const REAIS: Dependencias = {
  conectarTls: (o) => connect(o),
  buscar: (...a) => fetch(...a),
  relogio: {
    agora: () => Date.now(),
    esperar: (fn, ms) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  },
  enderecosProprios: () => Object.values(networkInterfaces()).flatMap((i) => i?.map((e) => e.address) ?? []),
};

const PRAZO_TLS_MS = 10_000;

/** Abre a conexão e espera o fim da negociação. Quem chama confere o certificado antes de escrever. */
export function abrirTls(d: Dependencias, o: ConnectionOptions): Promise<TLSSocket> {
  return new Promise((ok, falha) => {
    const s = d.conectarTls(o);
    const cancelar = d.relogio.esperar(() => s.destroy(new Error('Sem resposta.')), PRAZO_TLS_MS);
    // Continua ligado depois de aberta: erro sem ouvinte derrubaria o servidor.
    s.on('error', falha);
    s.once('close', () => {
      cancelar();
      falha(new Error('Conexão encerrada.'));
    });
    s.once('secureConnect', () => {
      cancelar();
      ok(s);
    });
  });
}
