import type { TLSSocket } from 'node:tls';
import { type Banco, ErroNegocio } from '../banco.ts';
import { acessoDe, guardarDigital } from './conexoes.ts';
import { distribuir } from './espacos.ts';
import { type Bruto, completo, juntar, normalizar } from './estado.ts';
import * as impressoes from './impressoes.ts';
import { conectarLocal, ErroAparelho, lerPesoLocal, SEM_RESPOSTA, testarArquivos, umPorVez } from './local.ts';
import { assinar, type Fim } from './mqtt.ts';
import { conectarNuvem, type Nuvem } from './nuvem.ts';
import {
  type AoVivo,
  type Conexao,
  type Dependencias,
  type Item,
  type Leitura,
  type PesoImpressao,
  REAIS,
  type ResultadoTeste,
} from './tipos.ts';

const SEGUNDO = 1000;
const MINUTO = 60 * SEGUNDO;
const ESPERAS_S = [5, 10, 20, 40, 80, 160, 300];
/** Nome, identificação e progresso podem chegar em mensagens separadas: só decidimos com tudo parado este tempo. */
const CONFIRMAR_MS = 10 * SEGUNDO;
const SILENCIO_MS = 5 * MINUTO;
const RESPOSTA_MS = 30 * SEGUNDO;
const TESTE_MS = 20 * SEGUNDO;
const AVISO_VENCIMENTO_MS = 7 * 24 * 60 * MINUTO;

const AVISOS: Record<Conexao, string | null> = {
  desligada: null,
  conectando: null,
  conectada: null,
  sem_conexao: 'Sem conexão.',
  recusada: 'Acesso recusado. Um administrador precisa conferir a conexão.',
  certificado: 'O certificado mudou. Um administrador precisa confirmar.',
  dados: 'A conexão precisa ser configurada de novo.',
  vencida: 'O acesso à nuvem venceu. Um administrador precisa conectar a conta de novo.',
};

export interface Acompanhamento {
  iniciar(): void;
  parar(): Promise<void>;
  /** Relê o cadastro. Fecha a conexão antiga antes de abrir outra. */
  reiniciar(impressoraId: number): Promise<void>;
  /** Nunca lança erro. */
  aoVivo(impressoraId: number): AoVivo;
  lendoPeso(impressaoId: number): boolean;
  /** Último certificado visto e ainda não confirmado. */
  certificadoNovo(impressoraId: number): string | null;
  testar(impressoraId: number): Promise<ResultadoTeste>;
}
export interface Bambu {
  acompanhamento: Acompanhamento;
  nuvem: Nuvem;
  /** Endereços deste computador, recusados no cadastro. Sem informar, vêm do sistema. */
  enderecosProprios?: () => string[];
}

/** Uma conexão MQTT. Queda, troca de modo ou teste começam outra, do zero. */
interface Canal {
  serie: string;
  bruto: Bruto;
  aceitoEm: number | null;
  /** Última mensagem, ou zero. */
  lidoEm: number;
  retomando: boolean;
  /** Última leitura tratada pela fila. */
  ultima: Leitura | null;
  assinatura: string;
  /** Identifica a contagem de 10 s atual. */
  contagem: object | null;
  confirmada: boolean;
  /** A impressão atual já foi tratada antes. */
  ignorada: boolean;
  fim: boolean;
  fechar(): void;
  pedirEstado(): void;
}

interface Monitor {
  id: number;
  /** Muda a cada recomeço: o que veio de antes é descartado. */
  geracao: number;
  conexao: Conexao;
  aviso: string | null;
  via: 'local' | 'nuvem' | null;
  serie: string;
  expiraEm: string | null;
  lidoEm: string | null;
  estado: Leitura | null;
  parcial: boolean;
  canal: Canal | null;
  tentativa: number;
  esperas: Set<() => void>;
  soquetes: Set<TLSSocket>;
  /** Transferências de arquivo: sobrevivem a uma reconexão. */
  arquivos: Set<TLSSocket>;
  fila: Promise<void>;
  /** Última leitura reconhecida como da impressão aberta. */
  aberta: { id: number; leitura: Leitura } | null;
  certificadoNovo: string | null;
  testando: boolean;
  ouvintes: Set<() => void>;
}

const ehAtiva = (l: Leitura) => l.situacao === 'imprimindo' || l.situacao === 'pausada';

export function criarAcompanhamento(db: Banco, segredo: string, nuvem: Nuvem, d: Dependencias = REAIS): Acompanhamento {
  const monitores = new Map<number, Monitor>();
  const buscas = new Map<number, Promise<void>>();
  let parado = false;
  const { relogio } = d;
  const iso = () => new Date(relogio.agora()).toISOString();

  function monitorDe(id: number) {
    let m = monitores.get(id);
    if (!m) {
      m = {
        id, geracao: 0, conexao: 'desligada', aviso: null, via: null, serie: '', expiraEm: null, lidoEm: null, estado: null,
        parcial: false, canal: null, tentativa: 0, esperas: new Set(), soquetes: new Set(), arquivos: new Set(),
        fila: Promise.resolve(), aberta: null, certificadoNovo: null, testando: false, ouvintes: new Set(),
      };
      monitores.set(id, m);
    }
    return m;
  }

  /** As mesmas dependências, lembrando os soquetes abertos para poder fechá-los. */
  const rastrear = (soquetes: Set<TLSSocket>): Dependencias => ({
    ...d,
    conectarTls: (o) => {
      if (parado) throw new Error('Acompanhamento encerrado.');
      const s = d.conectarTls(o);
      soquetes.add(s);
      s.once('close', () => soquetes.delete(s));
      return s;
    },
  });
  /** Um evento por vez. O erro não é registrado, porque pode trazer dados da impressora. */
  const naFila = (m: Monitor, fn: () => unknown) =>
    (m.fila = m.fila.then(async () => void (await fn())).catch(() => console.error(`Acompanhamento da impressora ${m.id}: falha ao gravar`)));

  function esperar(m: Monitor, fn: () => void, ms: number) {
    const cancelar = () => {
      m.esperas.delete(cancelar);
      parar();
    };
    const parar = relogio.esperar(() => {
      m.esperas.delete(cancelar);
      fn();
    }, ms);
    m.esperas.add(cancelar);
  }
  const avisarOuvintes = (m: Monitor) => [...m.ouvintes].forEach((o) => o());
  function mudar(m: Monitor, conexao: Conexao, aviso = AVISOS[conexao]) {
    m.conexao = conexao;
    m.aviso = aviso;
    avisarOuvintes(m);
  }

  // ---------- Conexão ----------

  /** Fecha tudo o que a conexão atual usa e invalida o que ainda estiver a caminho. */
  function interromper(m: Monitor) {
    m.geracao++;
    for (const cancelar of [...m.esperas]) cancelar();
    const canal = m.canal;
    m.canal = null;
    if (canal) {
      canal.fim = true;
      canal.fechar();
    }
    const fechando = [...m.soquetes].map((s) => new Promise<void>((ok) => (s.closed ? ok() : s.once('close', () => ok()))));
    for (const s of m.soquetes) s.destroy();
    return Promise.all(fechando);
  }
  const fecharArquivos = (m: Monitor) => [...m.arquivos].forEach((s) => s.destroy());

  function tentarDeNovo(m: Monitor, aviso?: string) {
    const espera = ESPERAS_S[Math.min(m.tentativa++, ESPERAS_S.length - 1)]!;
    esperar(m, () => iniciarConexao(m), espera * SEGUNDO);
    mudar(m, 'sem_conexao', aviso);
  }

  const iniciarConexao = (m: Monitor) => void conectar(m).catch(() => tentarDeNovo(m));

  const vencido = (m: Monitor) => m.expiraEm !== null && !(Date.parse(m.expiraEm) > relogio.agora());
  function conferirVencimento(m: Monitor) {
    esperar(
      m,
      () => {
        if (!vencido(m)) return conferirVencimento(m);
        void interromper(m);
        mudar(m, 'vencida');
      },
      MINUTO,
    );
  }

  async function conectar(m: Monitor) {
    const geracao = m.geracao;
    const a = acessoDe(db, segredo, m.id);
    if (a.modo === 'nenhuma') return mudar(m, 'desligada');
    const usuario = a.modo === 'local' ? 'bblp' : a.usuario;
    const senha = a.modo === 'local' ? a.codigo : a.acesso;
    if (!senha || !a.serie || !usuario) return mudar(m, 'dados');
    if (vencido(m)) return mudar(m, 'vencida');
    if (a.modo === 'local' && (!a.digital || a.digital === m.certificadoNovo)) m.certificadoNovo = null;
    let s: TLSSocket;
    let digital = '';
    try {
      const rede = rastrear(m.soquetes);
      if (a.modo === 'local') ({ canal: s, digital } = await conectarLocal(rede, a, 8883));
      else s = await conectarNuvem(rede);
    } catch (e) {
      if (geracao !== m.geracao) return;
      const tipo = e instanceof ErroAparelho ? e.tipo : 'rede';
      if (tipo !== 'certificado') return tentarDeNovo(m, tipo === 'outro_aparelho' ? (e as ErroAparelho).message : undefined);
      m.certificadoNovo = (e as ErroAparelho).digital ?? null;
      return mudar(m, 'certificado');
    }
    if (geracao !== m.geracao) return void s.destroy();

    const canal: Canal = {
      serie: a.serie, bruto: {}, aceitoEm: null, lidoEm: 0, retomando: true, ultima: null, assinatura: '', contagem: null,
      confirmada: false, ignorada: false, fim: false, fechar: () => {}, pedirEstado: () => {},
    };
    m.canal = canal;
    Object.assign(
      canal,
      assinar({
        canal: s,
        serie: a.serie,
        usuario,
        senha,
        relogio,
        aoAceitar: () => {
          canal.aceitoEm = relogio.agora();
          if (a.modo === 'local') {
            m.certificadoNovo = null;
            void naFila(m, () => guardarDigital(db, m.id, { ip: a.ip, serie: a.serie, digital }));
          } else conferirVencimento(m);
          mudar(m, 'conectada');
          aguardarResposta(m, canal);
        },
        aoLer: (b) => receber(m, canal, b),
        aoFim: (motivo) => terminou(m, canal, motivo),
      }),
    );
  }

  function terminou(m: Monitor, canal: Canal, motivo: Fim) {
    if (canal.fim) return;
    canal.fim = true;
    m.canal = null;
    for (const cancelar of [...m.esperas]) cancelar();
    if (motivo === 'recusado') return mudar(m, 'recusada');
    if (canal.aceitoEm !== null && relogio.agora() - canal.aceitoEm >= MINUTO) m.tentativa = 0;
    tentarDeNovo(m);
  }

  /** Depois de um pedido de estado: sem resposta, avisa, mas mantém o canal. */
  function aguardarResposta(m: Monitor, canal: Canal) {
    const pedidoEm = relogio.agora();
    esperar(
      m,
      () => {
        if (canal.lidoEm < pedidoEm) mudar(m, 'sem_conexao');
        vigiar(m, canal, pedidoEm);
      },
      RESPOSTA_MS,
    );
  }
  /** Muito tempo sem mensagem: pede o estado de novo, no máximo uma vez a cada 5 minutos. */
  function vigiar(m: Monitor, canal: Canal, pedidoEm: number) {
    esperar(
      m,
      () => {
        if (Math.max(canal.lidoEm, pedidoEm) + SILENCIO_MS > relogio.agora()) return vigiar(m, canal, pedidoEm);
        canal.pedirEstado();
        aguardarResposta(m, canal);
      },
      Math.max(canal.lidoEm, pedidoEm) + SILENCIO_MS - relogio.agora(),
    );
  }

  function receber(m: Monitor, canal: Canal, b: Bruto) {
    canal.bruto = juntar(canal.bruto, b);
    canal.lidoEm = relogio.agora();
    m.lidoEm = iso();
    const l = normalizar(canal.bruto);
    const pronta = completo(canal.bruto);
    // Logo após reconectar, a leitura incompleta não apaga a anterior.
    if (pronta || m.parcial || !m.estado) {
      m.estado = l;
      m.parcial = !pronta;
    }
    if (pronta) void naFila(m, () => processar(m, canal, l));
    if (m.conexao !== 'conectada') mudar(m, 'conectada');
    else avisarOuvintes(m);
  }

  // ---------- Impressão ----------

  async function processar(m: Monitor, canal: Canal, l: Leitura) {
    canal.ultima = l;
    const assinatura = JSON.stringify([ehAtiva(l) ? 'ativa' : l.situacao, l.nome, l.subtaskId]);
    if (assinatura !== canal.assinatura) {
      const contagem = {};
      Object.assign(canal, { assinatura, contagem, confirmada: false, ignorada: false });
      if (!canal.fim) {
        const conferir = () => {
          // Mudou enquanto esperava a vez na fila: outra contagem já começou.
          if (canal.fim || canal.contagem !== contagem) return;
          canal.confirmada = true;
          return decidir(m, canal, canal.ultima!);
        };
        esperar(m, () => void naFila(m, conferir), CONFIRMAR_MS);
      }
    }
    if (l.situacao === 'preparando') canal.retomando = true;
    await decidir(m, canal, l);
  }

  async function decidir(m: Monitor, canal: Canal, l: Leitura) {
    // Ao preparar, nome e identificação ainda podem ser os da impressão anterior.
    if (l.situacao === 'preparando' || l.situacao === 'desconhecida') return;
    const i = impressoes.emAndamento(db, m.id);
    if (i && impressoes.mesma(i, canal.serie, l, canal.retomando)) {
      canal.retomando = false;
      // A relação de espaços pode vir só no início.
      m.aberta = { id: i.id, leitura: { ...l, mapa: l.mapa ?? (m.aberta?.id === i.id ? m.aberta.leitura.mapa : null) } };
      await impressoes.atualizar(db, i, l, ehAtiva(l));
      if (l.situacao === 'concluida' || l.situacao === 'interrompida') await encerrar(m, i, l.situacao, l);
      else if (l.situacao === 'parada' && canal.confirmada) await encerrar(m, i, 'incerto', l);
      return;
    }
    if (!canal.confirmada) return;
    canal.retomando = false;
    if (!ehAtiva(l)) {
      if (i) await encerrar(m, i, 'incerto', l);
      return;
    }
    if (canal.ignorada) return;
    const abrindo = impressoes.abrir(db, { impressoraId: m.id, serie: canal.serie, leitura: l, agora: iso(), anterior: i?.id });
    if (i) buscarPeso(m, i.id, leituraDe(m, i, l), abrindo);
    const id = await abrindo;
    canal.ignorada = id === null;
    if (id === null) return;
    m.aberta = { id, leitura: l };
    buscarPeso(m, id, l);
  }

  /** Leitura da impressão `i`, mesmo que a atual já seja de outra. */
  const leituraDe = (m: Monitor, i: impressoes.Impressao, l: Leitura): Leitura =>
    m.aberta?.id === i.id ? m.aberta.leitura : { ...l, placa: null, mapa: null };

  async function encerrar(m: Monitor, i: impressoes.Impressao, resultado: impressoes.Resultado, l: Leitura) {
    const gravando = impressoes.encerrar(db, i.id, resultado, iso());
    if (!i.filamentos.length) buscarPeso(m, i.id, leituraDe(m, i, l), gravando);
    await gravando;
  }

  /**
   * Busca o peso fora da fila: pode levar minutos. É chamada ao abrir e, se o peso ainda faltar, ao encerrar.
   * Já conta como "lendo" antes de a pendência ser gravada (`depoisDe`), para a tela não abrir a janela sem os gramas.
   */
  function buscarPeso(m: Monitor, id: number, l: Leitura, depoisDe?: Promise<unknown>) {
    const anterior = buscas.get(id);
    const busca = (async () => {
      await anterior;
      await depoisDe;
      const i = impressoes.obterImpressao(db, id);
      if (parado || !i || i.filamentos.length) return;
      /** Lido na hora do uso: enquanto a busca esperava a vez, o acesso pode ter sido trocado ou removido. */
      const acesso = () => {
        const a = acessoDe(db, segredo, m.id);
        return !parado && a.modo !== 'nenhuma' && a.serie === i.serie ? a : null;
      };
      const alvo = { nome: i.nome, subtaskId: impressoes.idDaChave(i.chave), placa: l.placa };
      const agora = acesso();
      const r =
        agora?.modo === 'nuvem'
          ? agora.acesso
            ? await nuvem.peso(agora.acesso, agora.serie, alvo, i.inicioEm)
            : null
          : await umPorVez(async () => {
              const a = acesso();
              return a?.modo === 'local' && a.codigo ? lerPesoLocal(rastrear(m.arquivos), a, a.codigo, alvo) : null;
            });
      const filamentos = r ? distribuir(r.filamentos, l) : [];
      if (r && filamentos.length && !parado) await naFila(m, () => impressoes.guardarFilamentos(db, id, filamentos, r.tempoMin));
    })()
      // Sem o peso, a pessoa preenche os gramas.
      .catch(() => {})
      .finally(() => {
        if (buscas.get(id) === busca) buscas.delete(id);
      });
    buscas.set(id, busca);
  }

  // ---------- Uso pelas rotas ----------

  async function reiniciar(id: number) {
    if (parado) return;
    const m = monitorDe(id);
    const fechou = interromper(m);
    const geracao = m.geracao;
    const a = acessoDe(db, segredo, id);
    const serie = a.modo === 'nenhuma' ? '' : a.serie;
    if (serie !== m.serie) Object.assign(m, { serie, estado: null, lidoEm: null, parcial: false });
    m.via = a.modo === 'nenhuma' ? null : a.modo;
    m.expiraEm = a.modo === 'nuvem' ? a.expiraEm : null;
    m.tentativa = 0;
    if (a.modo !== 'local') fecharArquivos(m);
    mudar(m, a.modo === 'nenhuma' ? 'desligada' : 'conectando');
    // O banco pode dar o mesmo número a outra impressora.
    if (!db.prepare('SELECT 1 FROM impressora WHERE id = ?').get(id)) monitores.delete(id);
    await fechou;
    if (geracao === m.geracao && a.modo !== 'nenhuma') iniciarConexao(m);
  }

  /** Espera a primeira leitura completa ou o motivo de ela não vir. */
  function esperarLeitura(m: Monitor) {
    return new Promise<Leitura | null>((ok) => {
      const terminar = (l: Leitura | null) => {
        cancelar();
        m.ouvintes.delete(conferir);
        ok(l);
      };
      const conferir = () => {
        if (m.canal && completo(m.canal.bruto)) terminar(normalizar(m.canal.bruto));
        else if (parado || (m.conexao !== 'conectando' && m.conexao !== 'conectada')) terminar(null);
      };
      const cancelar = relogio.esperar(() => terminar(null), TESTE_MS);
      m.ouvintes.add(conferir);
      conferir();
    });
  }

  /** Diz se os gramas foram lidos ou só o acesso funcionou. */
  function textoDoPeso(acesso: string, r: PesoImpressao | null) {
    const total = Math.round(r?.filamentos.reduce((soma, f) => soma + f.gramas, 0) ?? 0);
    return total > 0 ? `${acesso} Última impressão: ${total} g previstos.` : `${acesso} Os gramas da última impressão não foram achados.`;
  }

  async function testarPeso(m: Monitor, l: Leitura): Promise<Item> {
    try {
      // A impressão digital da primeira conexão é guardada pela fila.
      await m.fila;
      const a = acessoDe(db, segredo, m.id);
      if (a.modo === 'local' && a.codigo) {
        const { codigo } = a;
        const n = await testarArquivos(rastrear(m.arquivos), a, codigo);
        const r = n && l.nome ? await umPorVez(() => lerPesoLocal(rastrear(m.arquivos), a, codigo, l)).catch(() => null) : null;
        return { ok: true, texto: textoDoPeso(`Acesso aos arquivos liberado. Impressões guardadas: ${n}.`, r) };
      }
      if (a.modo === 'nuvem' && a.acesso) {
        const r = await nuvem.peso(a.acesso, a.serie, l, iso());
        return { ok: true, texto: textoDoPeso('A lista de impressões da conta respondeu.', r) };
      }
      return { ok: false, texto: AVISOS.dados! };
    } catch (e) {
      return { ok: false, texto: e instanceof ErroAparelho || e instanceof ErroNegocio ? e.message : SEM_RESPOSTA };
    }
  }

  return {
    iniciar() {
      const linhas = db.prepare("SELECT impressora_id AS id FROM conexao_impressora WHERE modo <> 'nenhuma'").all();
      for (const { id } of linhas) void reiniciar(id as number).catch(() => {});
    },
    async parar() {
      parado = true;
      const fechando = [...monitores.values()].map((m) => {
        fecharArquivos(m);
        const fechou = interromper(m);
        avisarOuvintes(m);
        return fechou;
      });
      await Promise.all(fechando);
      await Promise.all([...monitores.values()].map((m) => m.fila));
    },
    reiniciar,
    aoVivo(id) {
      const m = monitores.get(id);
      if (!m) return { ...DESLIGADA };
      let impressao: AoVivo['impressao'] = null;
      try {
        const filamentos = impressoes.emAndamento(db, id)?.filamentos.map(({ espaco, gramas }) => ({ espaco, gramas })) ?? [];
        if (filamentos.length) impressao = { filamentos, totalG: filamentos.reduce((soma, f) => soma + f.gramas, 0) };
      } catch {
        // O quadro continua com o que está na memória.
      }
      // Escolha campo a campo: a leitura tem dados de uso interno.
      const e = m.estado;
      return {
        conexao: m.conexao,
        via: m.via,
        aviso: m.aviso,
        lidoEm: m.lidoEm,
        estado: e && {
          situacao: e.situacao, nome: e.nome, progresso: e.progresso, camada: e.camada, camadas: e.camadas,
          restanteMin: e.restanteMin, emUso: e.emUso, ams: e.ams,
        },
        impressao,
        nuvemVence: m.expiraEm && Date.parse(m.expiraEm) - relogio.agora() <= AVISO_VENCIMENTO_MS ? m.expiraEm : null,
      };
    },
    lendoPeso: (id) => buscas.has(id),
    certificadoNovo: (id) => monitores.get(id)?.certificadoNovo ?? null,
    async testar(id) {
      if (acessoDe(db, segredo, id).modo === 'nenhuma') throw new ErroNegocio('Escolha e salve uma conexão antes de testar.', 409);
      const m = monitorDe(id);
      if (m.testando) throw new ErroNegocio('Já há um teste em andamento.', 409);
      m.testando = true;
      try {
        // A conexão é uma só: o teste recomeça a que existe.
        await reiniciar(id);
        const l = await esperarLeitura(m);
        if (!l) {
          const texto = m.conexao === 'conectada' ? 'Conectou, mas a impressora não informou o estado. Confira se ela está ligada.' : (m.aviso ?? SEM_RESPOSTA);
          const naoTestado = { ok: false, texto: 'Não testado, porque o estado não foi lido.' };
          return { estado: { ok: false, texto }, ams: naoTestado, peso: naoTestado, certificadoNovo: m.certificadoNovo };
        }
        return {
          estado: { ok: true, texto: 'A impressora informou o estado.' },
          ams: l.ams.length
            ? { ok: true, texto: `Espaços informados: ${l.ams.length}.` }
            : { ok: false, texto: 'Nenhum espaço foi informado. Se a impressora não tem AMS, está certo.' },
          peso: await testarPeso(m, l),
          certificadoNovo: m.certificadoNovo,
        };
      } finally {
        m.testando = false;
      }
    },
  };
}

const DESLIGADA: AoVivo = { conexao: 'desligada', via: null, aviso: null, lidoEm: null, estado: null, impressao: null, nuvemVence: null };
const indisponivel = () => Promise.reject(new ErroNegocio('A leitura de impressoras está desligada neste servidor.', 409));

/** Sem leitura de impressoras: o resto do sistema funciona igual. */
export const SEM_BAMBU: Bambu = {
  acompanhamento: {
    iniciar: () => {},
    parar: () => Promise.resolve(),
    reiniciar: () => Promise.resolve(),
    aoVivo: () => ({ ...DESLIGADA }),
    lendoPeso: () => false,
    certificadoNovo: () => null,
    testar: indisponivel,
  },
  nuvem: { enviarCodigo: indisponivel, entrar: indisponivel, impressoras: indisponivel, peso: indisponivel },
};
