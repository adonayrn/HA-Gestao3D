import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { garantirAdmin } from '../../servidor/acessos.ts';
import { criarApp } from '../../servidor/app.ts';
import type { Auth } from '../../servidor/auth.ts';
import { criarAcompanhamento } from '../../servidor/bambu/acompanhamento.ts';
import * as conexoes from '../../servidor/bambu/conexoes.ts';
import * as impressoes from '../../servidor/bambu/impressoes.ts';
import { criarNuvem, mascarar } from '../../servidor/bambu/nuvem.ts';
import type { Dependencias } from '../../servidor/bambu/tipos.ts';
import { abrirBanco } from '../../servidor/banco.ts';
import { lerConfig } from '../../servidor/config.ts';
import { ACESSO, CODIGO_DA_NUVEM, EMAIL, NuvemFalsa } from './nuvem.ts';
import { type Arquivos, assentar, ate, type Broker, CODIGO, criarSimulador, IP, OUTRA_SERIE, RelogioFalso, SERIE } from './simulador.ts';

const ORIGEM = 'http://localhost:3000';
export const ADMIN = 'admin@exemplo.test';
export const PESSOA = 'pessoa@exemplo.test';
export const SEGREDO = 'segredo-somente-de-teste-'.padEnd(40, 'x');
export const autor = { nome: 'Teste', email: ADMIN };
/** IP deste computador na rede simulada. */
export const IP_PROPRIO = '192.168.1.2';
/** Um defeito que deixa algo esperando falha com nome, em vez de travar a suíte. */
export const PRAZO = { timeout: 15_000 };
export const CONEXAO = '/api/admin/impressoras/1/conexao';

/** O que só o administrador pode ver, e só na tela de conexão. */
const RESERVADOS = [CODIGO, ACESSO, CODIGO_DA_NUVEM, SERIE, OUTRA_SERIE, IP, EMAIL];
export function semReservados(texto: string, onde: string, lista = RESERVADOS) {
  for (const r of lista) assert.ok(!texto.toUpperCase().includes(r.toUpperCase()), `${onde} mostra "${r}"`);
}

export const AMS = {
  tray_now: '0',
  ams: [
    {
      id: '0',
      tray: [
        { id: '0', tray_type: 'PLA', tray_color: 'FA0000FF' },
        { id: '1', tray_type: 'PLA', tray_color: '0000F0FF' },
        { id: '2', tray_type: 'PETG', tray_color: '00A000FF' },
        { id: '3' },
      ],
    },
  ],
};
/** Estado completo, como a resposta ao pedido de estado. */
export const estado = (gcode_state: string, subtask_name: string, mc_percent: number, resto: object = {}) => ({
  gcode_state, subtask_name, mc_percent, subtask_id: '0', ams: AMS, ...resto,
});

// Nenhum teste desta pasta pode sair para a rede.
globalThis.fetch = () => Promise.reject(new Error('Os testes não usam a internet.'));

export type Ambiente = Awaited<ReturnType<typeof criarAmbiente>>;

export async function criarAmbiente(t: TestContext) {
  const pasta = mkdtempSync(join(tmpdir(), 'gestao3d-bambu-'));
  const cfg = lerConfig({ BETTER_AUTH_SECRET: SEGREDO, ADMIN_EMAIL: ADMIN, APP_URL: ORIGEM, DB_PATH: join(pasta, 'teste.sqlite') });
  const db = abrirBanco(cfg.banco);
  garantirAdmin(db, ADMIN);
  db.prepare("INSERT INTO autorizado (email, papel, criado_em) VALUES (?, 'usuario', 'x')").run(PESSOA);
  db.exec("UPDATE impressora SET ams = 4; INSERT INTO local (tipo, identificacao) VALUES ('gaveta', 'G1')");

  const relogio = new RelogioFalso();
  const sim = await criarSimulador(relogio);
  const nuvem = new NuvemFalsa();
  const deps: Dependencias = { conectarTls: sim.conectarTls, buscar: nuvem.buscar, relogio, enderecosProprios: () => [IP_PROPRIO] };
  /** O login em si é testado em api.test.ts. Aqui, o cookie é o e-mail. */
  const auth = {
    api: {
      getSession: ({ headers }: { headers: Headers }) => {
        const email = headers.get('cookie');
        return Promise.resolve(email ? { user: { name: 'Pessoa', email } } : null);
      },
    },
  } as unknown as Auth;

  const registros: string[] = [];
  for (const nivel of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    t.mock.method(console, nivel, (...a: unknown[]) => void registros.push(a.map((x) => (x instanceof Error ? `${x.stack} ${String(x.cause)}` : JSON.stringify(x))).join(' ')));
  }

  function subir(segredo = SEGREDO) {
    const api = criarNuvem(deps);
    const acompanhamento = criarAcompanhamento(db, segredo, api, deps);
    return {
      acompanhamento,
      app: criarApp({ ...cfg, segredo }, db, auth, { acompanhamento, nuvem: api, enderecosProprios: deps.enderecosProprios }),
    };
  }

  const a = {
    db, cfg, pasta, sim, nuvem, relogio, deps, registros,
    ...subir(),
    /** Encerra e abre de novo, como ao reiniciar o servidor. */
    async reiniciarServidor(segredo?: string) {
      await a.acompanhamento.parar();
      Object.assign(a, subir(segredo));
      a.acompanhamento.iniciar();
    },
    async chamar(quem: string | null, metodo: string, rota: string, corpo: unknown = {}) {
      const r = await a.app.request(ORIGEM + rota, {
        method: metodo,
        headers: { origin: ORIGEM, 'content-type': 'application/json', ...(quem && { cookie: quem }) },
        body: metodo === 'GET' ? undefined : JSON.stringify(corpo),
      });
      const texto = await r.text();
      if (quem !== ADMIN) semReservados(texto, `${metodo} ${rota}, sem ser administrador,`);
      // Nem o administrador recebe de volta o que é segredo.
      semReservados(texto, `${metodo} ${rota}`, [CODIGO, ACESSO, CODIGO_DA_NUVEM, EMAIL]);
      return { status: r.status, texto, dados: JSON.parse(texto) as any }; // eslint-disable-line @typescript-eslint/no-explicit-any
    },
    admin: (metodo: string, rota = '', corpo?: unknown) => a.chamar(ADMIN, metodo, CONEXAO + rota, corpo),

    // ---------- Preparação ----------

    /** Rolo novo, com compra e, se informado, montado em um espaço. */
    rolo(gramas = 1000, espaco?: number) {
      const id = Number(
        db
          .prepare(
            `INSERT INTO filamento (material, cor, loja, preco_centavos, data_compra, quantidade_g, local_id, criado_em)
             VALUES ('PLA', 'Vermelho', 'Loja', 9000, '2026-01-01', ?, 1, 'x')`,
          )
          .run(gramas).lastInsertRowid,
      );
      const compra = db
        .prepare("INSERT INTO movimentacao (filamento_id, tipo, delta_g, usuario_nome, usuario_email, criado_em) VALUES (?, 'compra', ?, 'T', ?, 'x')")
        .run(id, gramas, ADMIN).lastInsertRowid;
      if (espaco) db.prepare('INSERT INTO rolo_impressora (filamento_id, impressora_id, espaco, desde) VALUES (?, 1, ?, ?)').run(id, espaco, compra);
      return id;
    },
    saldo: (id: number) => db.prepare('SELECT SUM(delta_g) AS g FROM movimentacao WHERE filamento_id = ?').get(id)!.g as number,
    cadastrarLocal: (d: object = {}) =>
      conexoes.salvarConexao(db, SEGREDO, autor, 1, { modo: 'local', ip: IP, serie: SERIE, codigo: CODIGO, ...d }, []),
    async cadastrarNuvem(expiraEm = new Date(relogio.agora() + 90 * 86_400_000).toISOString()) {
      await conexoes.salvarConta(db, SEGREDO, autor, 1, { acesso: ACESSO, email: mascarar(EMAIL), usuario: 'u_123456', expiraEm: new Date(Date.now() + 90 * 86_400_000).toISOString() });
      await conexoes.salvarConexao(db, SEGREDO, autor, 1, { modo: 'nuvem', serie: SERIE }, []);
      db.prepare('UPDATE conexao_impressora SET nuvem_expira_em = ?').run(expiraEm);
    },

    // ---------- Acompanhamento ----------

    vivo: () => a.acompanhamento.aoVivo(1),
    linhas: () => db.prepare('SELECT id, nome, chave, situacao, resultado, progresso, progresso_inicial AS inicial FROM impressao ORDER BY id').all().map((l) => ({ ...l })) as unknown as Linha[],
    pendentes: () => impressoes.listarPendentes(db, a.acompanhamento.lendoPeso),
    semBuscas: () => ate(() => a.linhas().every((l) => !a.acompanhamento.lendoPeso(l.id)), 'fim da busca do peso'),
    /** Liga com o estado informado e espera a primeira leitura. */
    async ligar(inicial: object, broker: Broker = sim.mqtt) {
      broker.estado = inicial;
      const antes = broker.ligacoes.length;
      a.acompanhamento.iniciar();
      await a.conectada(broker, antes);
    },
    async conectada(broker: Broker, antes: number) {
      await ate(() => broker.ligacoes.length > antes && a.vivo().conexao === 'conectada' && a.vivo().estado, 'conexão com leitura');
      await a.sincronizar(broker);
    },
    /** Garante que tudo o que a impressora mandou até aqui já foi tratado. */
    async sincronizar(broker: Broker = sim.mqtt) {
      const marca = 1 + (++marcas % 99_000);
      broker.mandar({ mc_remaining_time: marca });
      await ate(() => a.vivo().estado?.restanteMin === marca, 'leitura da marca');
      await assentar();
    },
    /** Manda mensagens e espera o tratamento. */
    async mandar(...mensagens: object[]) {
      for (const m of mensagens) sim.mqtt.mandar(m);
      await a.sincronizar();
    },
    /** Passa os 10 s de confirmação e o que vier depois. */
    async confirmar(broker: Broker = sim.mqtt) {
      relogio.avancar(10_000);
      await assentar();
      await a.semBuscas();
      await a.sincronizar(broker);
    },
    /** Tempo longo com as conexões abertas: cada ping é respondido antes do próximo passo, como na vida real. */
    async passar(ms: number, passo = 20_000, aCadaPasso?: () => unknown) {
      for (let falta = ms; falta > 0; falta -= passo) {
        const abertos = sim.clientes
          .filter((s) => !s.destroyed)
          .map((s) => ({ s, escritos: s.bytesWritten, eco: new Promise((ok) => s.once('data', ok).once('close', ok)) }));
        relogio.avancar(Math.min(falta, passo));
        await Promise.all(abertos.map(({ s, escritos, eco }) => s.bytesWritten > escritos && eco));
        await assentar();
        await aCadaPasso?.();
      }
    },
  };
  let marcas = 0;

  t.after(async () => {
    await a.acompanhamento.parar();
    try {
      conferirRegras(sim.mqtt, sim.arquivos);
      conferirRegras(sim.nuvem, sim.arquivos);
      semReservados(registros.join('\n'), 'O log');
      semReservados(JSON.stringify(db.prepare('SELECT * FROM auditoria').all()), 'A auditoria');
      semReservados(JSON.stringify(db.prepare('SELECT * FROM movimentacao').all()), 'O histórico');
      await ate(() => sim.mqtt.vivas + sim.nuvem.vivas === 0, 'fim das conexões depois de encerrar');
      await ate(() => relogio.pendentes === 0, 'fim das esperas depois de encerrar');
    } finally {
      await sim.fechar();
      db.close();
      rmSync(pasta, { recursive: true, force: true });
    }
  });
  return a;
}

export interface Linha {
  id: number;
  nome: string;
  chave: string;
  situacao: string;
  resultado: string;
  progresso: number;
  inicial: number;
}

/** Vale para todo teste: só leitura, em qualquer caminho. */
function conferirRegras(broker: Broker, arquivos: Arquivos) {
  for (const { topico, texto } of broker.publicados) {
    assert.match(topico, new RegExp(`^device/(${SERIE}|${OUTRA_SERIE})/request$`));
    assert.deepEqual(JSON.parse(texto), { pushing: { sequence_id: '0', command: 'pushall' } });
  }
  // CONNECT, PUBLISH, SUBSCRIBE e PING.
  for (const l of broker.ligacoes) assert.deepEqual(l.tipos.filter((n) => ![1, 3, 8, 12].includes(n)), []);
  const leitura = ['USER', 'PASS', 'PBSZ', 'PROT', 'TYPE', 'PASV', 'NLST', 'RETR', 'QUIT'];
  assert.deepEqual(arquivos.comandos.filter((c) => !leitura.includes(c.split(' ')[0]!)), []);
}
