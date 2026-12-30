import { randomBytes } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import { type Bruto, lerMensagem } from './estado.ts';
import { criarAcumulador, type Relogio } from './tipos.ts';

/** MQTT 3.1.1, só o necessário para assinar um tópico e pedir o estado. */

export type Fim = 'queda' | 'recusado' | 'invalido' | 'fechado';

const MENSAGEM_MAX = 512 * 1024;
const PING_MS = 20_000;
const SILENCIO_MS = 60_000;
/** Respostas da conexão que não adianta repetir: usuário, senha ou identificação recusados. */
const RECUSAS = [1, 2, 4, 5];

const campo = (t: string) => {
  const b = Buffer.from(t);
  return Buffer.concat([Buffer.from([b.length >> 8, b.length & 255]), b]);
};
function pacote(tipo: number, corpo: Buffer) {
  const tamanho: number[] = [];
  let n = corpo.length;
  do {
    const resto = n % 128;
    n = Math.floor(n / 128);
    tamanho.push(n ? resto | 128 : resto);
  } while (n);
  return Buffer.concat([Buffer.from([tipo, ...tamanho]), corpo]);
}

/** Tamanho do corpo e onde ele começa. Nulo: faltam bytes. */
function lerTamanho(b: Buffer) {
  let tamanho = 0;
  for (let i = 1; i <= 4; i++) {
    if (i >= b.length) return null;
    tamanho += (b[i]! & 127) * 128 ** (i - 1);
    if (!(b[i]! & 128)) return { tamanho, inicio: i + 1 };
  }
  return { tamanho: Infinity, inicio: 5 };
}

interface Assinatura {
  /** Conexão já aberta e conferida. */
  canal: TLSSocket;
  serie: string;
  usuario: string;
  senha: string;
  relogio: Relogio;
  aoAceitar(): void;
  aoLer(b: Bruto): void;
  /** Chamado uma vez só. */
  aoFim(motivo: Fim): void;
}

export function assinar({ canal: s, serie, usuario, senha, relogio, aoAceitar, aoLer, aoFim }: Assinatura) {
  const topico = `device/${serie}/report`;
  const recebido = criarAcumulador();
  /** A impressora aceita a entrada e depois a leitura, uma vez cada. */
  let etapa: 'entrando' | 'assinando' | 'lendo' = 'entrando';
  let ultimoByte = relogio.agora();
  let acabou = false;
  let cancelarPing = () => {};

  const encerrar = (motivo: Fim) => {
    if (acabou) return;
    acabou = true;
    cancelarPing();
    s.destroy();
    aoFim(motivo);
  };
  /** Única publicação que existe: pedir o estado completo. Nada aqui comanda a impressora. */
  const pedirEstado = () => {
    if (acabou) return;
    const pedido = Buffer.from('{"pushing":{"sequence_id":"0","command":"pushall"}}');
    s.write(pacote(0x30, Buffer.concat([campo(`device/${serie}/request`), pedido])));
  };
  const pingar = () => {
    cancelarPing = relogio.esperar(() => {
      if (relogio.agora() - ultimoByte >= SILENCIO_MS) return encerrar('queda');
      s.write(Buffer.from([0xc0, 0]));
      pingar();
    }, PING_MS);
  };

  const tratar = (tipo: number, corpo: Buffer) => {
    const espera = { 2: 'entrando', 9: 'assinando' }[tipo >> 4];
    if (espera ? espera !== etapa : etapa === 'entrando') return encerrar('invalido');
    if (tipo >> 4 === 2) {
      if (corpo[1] !== 0) return encerrar(RECUSAS.includes(corpo[1] ?? -1) ? 'recusado' : 'queda');
      etapa = 'assinando';
      s.write(pacote(0x82, Buffer.concat([Buffer.from([0, 1]), campo(topico), Buffer.from([0])])));
    } else if (tipo >> 4 === 9) {
      if (corpo[2] === undefined || corpo[2] === 0x80) return encerrar('recusado');
      etapa = 'lendo';
      pedirEstado();
      aoAceitar();
    } else if (tipo >> 4 === 3 && corpo.length >= 2) {
      const fimTopico = 2 + corpo.readUInt16BE(0);
      if (corpo.toString('utf8', 2, fimTopico) !== topico) return;
      let json: unknown;
      try {
        json = JSON.parse(corpo.toString('utf8', fimTopico + ((tipo >> 1) & 3 ? 2 : 0)));
      } catch {
        return;
      }
      const lida = lerMensagem(json);
      if (lida) aoLer(lida);
    }
  };

  s.on('data', (d: Buffer) => {
    ultimoByte = relogio.agora();
    recebido.somar(d);
    const bytes = recebido.tudo();
    let tratado = 0;
    while (!acabou) {
      const resto = bytes.subarray(tratado);
      const t = lerTamanho(resto);
      if (!t) break;
      if (t.tamanho > MENSAGEM_MAX) return encerrar('invalido');
      const fim = t.inicio + t.tamanho;
      if (resto.length < fim) break;
      tratado += fim;
      tratar(resto[0]!, resto.subarray(t.inicio, fim));
    }
    if (tratado) recebido.descartar(tratado);
  });
  s.on('error', () => encerrar('queda'));
  s.on('close', () => encerrar('queda'));
  if (s.destroyed) queueMicrotask(() => encerrar('queda'));
  else {
    s.write(
      pacote(
        0x10,
        Buffer.concat([
          campo('MQTT'),
          Buffer.from([4, 0xc2, 0, 60]),
          campo(`gestao3d-${randomBytes(4).toString('hex')}`),
          campo(usuario),
          campo(senha),
        ]),
      ),
    );
    pingar();
  }
  return { pedirEstado, fechar: () => encerrar('fechado') };
}
