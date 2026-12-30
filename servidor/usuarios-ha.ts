// Usuários do Home Assistant: a lista, o administrador e a senha vêm dele. Aqui fica só uma cópia, para o histórico e as permissões.
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { apagarConta, type Papel, papelDe } from './acessos.ts';
import { agora, auditar, type Banco, transacao } from './banco.ts';

/** Autor na auditoria. */
const AUTOR = 'Home Assistant';
const GRUPO_ADMIN = 'system-admin';
/** Marca, no lugar da senha cifrada, as contas em que quem confere a senha é o Home Assistant. */
export const SENHA_DO_HA = 'ha:';

export interface UsuarioHa {
  id: string;
  nome: string;
  /** Vazio: a pessoa não tem usuário e senha no Home Assistant e só entra pela barra lateral. */
  login: string;
  papel: Papel;
  dono: boolean;
}

const Lista = z.array(
  z.object({
    id: z.string().regex(/^[\w-]{1,64}$/),
    username: z.string().nullish(),
    name: z.string().nullish(),
    is_owner: z.boolean(),
    is_active: z.boolean(),
    system_generated: z.boolean(),
    group_ids: z.array(z.string()),
  }),
);

export const normalizarLogin = (login: string) => login.trim().toLowerCase();

/** Pessoas ativas. As contas internas do Home Assistant ficam de fora. */
export function lerLista(resposta: unknown): UsuarioHa[] {
  const pessoas = Lista.parse(resposta).filter((u) => u.is_active && !u.system_generated);
  // Sempre há um administrador. Sem ele a resposta está errada, e aplicá-la tiraria o acesso de todos.
  if (!pessoas.some((u) => u.is_owner || u.group_ids.includes(GRUPO_ADMIN))) throw new Error('A lista de usuários do Home Assistant veio sem administrador.');
  return pessoas.map((u) => ({
    id: u.id,
    nome: u.name?.trim() || u.username?.trim() || 'Sem nome',
    login: normalizarLogin(u.username ?? ''),
    papel: u.is_owner || u.group_ids.includes(GRUPO_ADMIN) ? 'admin' : 'usuario',
    dono: u.is_owner,
  }));
}

/**
 * Conta que o proprietário assume quando a opção do e-mail está vazia: o administrador de antes do Home Assistant.
 * Com mais de um, o sistema não escolhe: as contas que sobram são removidas.
 */
export function adminAnterior(db: Banco): string {
  if (db.prepare('SELECT 1 FROM usuario_ha').get()) return '';
  const admins = db.prepare("SELECT email FROM autorizado WHERE papel = 'admin'").all() as { email: string }[];
  if (admins.length > 1) {
    throw new Error('O banco tem mais de um administrador. Preencha a opção "E-mail do administrador" com o e-mail que o proprietário do Home Assistant usava e inicie de novo.');
  }
  return admins[0]?.email ?? '';
}

/**
 * Deixa os acessos iguais à lista: inclui, atualiza e remove, tudo ou nada.
 * O sistema identifica cada conta por um e-mail, que o Home Assistant não tem: ele é criado a partir do id.
 * O proprietário assume a conta de `emailDoAdmin`, para manter o que ela já registrou. Vazio: ele ganha uma conta nova.
 */
export function gravarUsuarios(db: Banco, lista: UsuarioHa[], emailDoAdmin: string) {
  return transacao(db, () => {
    const emails = new Set<string>();
    for (const u of lista) {
      const antes = db.prepare('SELECT email, nome, login, ativo FROM usuario_ha WHERE id = ?').get(u.id);
      const contaLivre = !db.prepare('SELECT 1 FROM usuario_ha WHERE email = ?').get(emailDoAdmin);
      const email = (antes?.email as string | undefined) ?? (u.dono && emailDoAdmin && contaLivre ? emailDoAdmin : `${u.id.toLowerCase()}@ha.invalid`);
      emails.add(email);

      const papelAntes = papelDe(db, email);
      const novo = antes?.ativo !== 1;
      if (novo || antes.nome !== u.nome || antes.login !== u.login || papelAntes !== u.papel) {
        db.prepare(
          `INSERT INTO usuario_ha (id, email, nome, login, ativo) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT (id) DO UPDATE SET nome = excluded.nome, login = excluded.login, ativo = 1`,
        ).run(u.id, email, u.nome, u.login);
        db.prepare(
          `INSERT INTO autorizado (email, papel, criado_em) VALUES (?, ?, ?)
           ON CONFLICT (email) DO UPDATE SET papel = excluded.papel`,
        ).run(email, u.papel, agora());
        gravarConta(db, email, u, novo);
        if (novo) auditar(db, AUTOR, 'Incluiu usuário', `${u.nome} (${u.papel})`);
        else if (papelAntes !== u.papel) auditar(db, AUTOR, 'Mudou o perfil', `${u.nome} (${u.papel})`);
      }
    }
    for (const { email } of db.prepare('SELECT email FROM autorizado').all() as { email: string }[]) {
      if (emails.has(email)) continue;
      const nome = db.prepare('SELECT nome FROM usuario_ha WHERE email = ?').get(email)?.nome as string | undefined;
      apagarConta(db, email);
      // O nome fica, para a auditoria.
      db.prepare('UPDATE usuario_ha SET ativo = 0 WHERE email = ?').run(email);
      auditar(db, AUTOR, 'Removeu acesso', nome ?? email);
    }
  });
}

function gravarConta(db: Banco, email: string, u: UsuarioHa, nova: boolean) {
  const data = agora();
  let id = db.prepare('SELECT id FROM user WHERE email = ?').get(email)?.id as string | undefined;
  if (id) {
    db.prepare('UPDATE user SET name = ?, emailVerified = 1, updatedAt = ? WHERE id = ?').run(u.nome, data, id);
    // Conta que já existia: quem entrou com a senha antiga precisa entrar de novo.
    if (nova) db.prepare('DELETE FROM session WHERE userId = ?').run(id);
  } else {
    id = randomUUID();
    db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)').run(id, u.nome, email, data, data);
  }
  db.prepare('DELETE FROM account WHERE userId = ?').run(id);
  if (!u.login) return;
  db.prepare(
    `INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, 'credential', ?, ?, ?, ?)`,
  ).run(randomUUID(), id, id, SENHA_DO_HA + u.login, data, data);
}

const ativo = (db: Banco, campo: 'id' | 'login', valor: string) =>
  db.prepare(`SELECT email, nome FROM usuario_ha WHERE ativo = 1 AND ${campo} = ?`).get(valor) as { email: string; nome: string } | undefined;
export const usuarioPorId = (db: Banco, id: string) => ativo(db, 'id', id);
export const usuarioPorLogin = (db: Banco, login: string) => ativo(db, 'login', normalizarLogin(login));

// ---------- Conversa com o Home Assistant ----------

export interface ContasHa {
  /** Lê a lista de novo. Falha se o Home Assistant não responder. */
  sincronizar(): Promise<void>;
  conferirSenha(login: string, senha: string): Promise<boolean>;
}

const ENDERECOS = { lista: 'ws://supervisor/core/websocket', senha: 'http://supervisor/auth' };
const PRAZO_MS = 10_000;
/** Troca do nome de usuário não gera aviso: a releitura periódica a alcança. */
const RELER_MS = 5 * 60_000;
/** O aviso de pessoa nova chega antes de ela ter nome de usuário. Por isso há uma segunda leitura. */
const APOS_AVISO_MS = [300, 5_000];
const ESPERA_MAX_MS = 60_000;

type Mensagem = { type?: string; id?: number; success?: boolean; result?: unknown };

export function criarContas(db: Banco, emailDoAdmin: string, token: string, enderecos = ENDERECOS) {
  let ws: WebSocket | undefined;
  let pronta: Promise<void> | undefined;
  let lendo: Promise<void> | undefined;
  let ultimoId = 0;
  let falhas = 0;
  let parado = false;
  let avisou = false;
  const respostas = new Map<number, { pronto: (v: unknown) => void; falhou: (e: Error) => void }>();
  const relogios = new Set<NodeJS.Timeout>();

  function depois(ms: number, fazer: () => void) {
    const r = setTimeout(() => {
      relogios.delete(r);
      fazer();
    }, ms);
    relogios.add(r);
  }

  function pedir(tipo: string, dados: object = {}): Promise<unknown> {
    const id = ++ultimoId;
    return new Promise((pronto, falhou) => {
      const prazo = setTimeout(() => {
        // Conexão presa: fechar faz abrir outra.
        ws?.close();
        falhou(new Error('O Home Assistant não respondeu.'));
      }, PRAZO_MS);
      const encerrar = <T>(fim: (v: T) => void) => (v: T) => {
        clearTimeout(prazo);
        respostas.delete(id);
        fim(v);
      };
      respostas.set(id, { pronto: encerrar(pronto), falhou: encerrar(falhou) });
      ws!.send(JSON.stringify({ id, type: tipo, ...dados }));
    });
  }

  function conectar(): Promise<void> {
    return (pronta ??= new Promise<void>((pronto, falhou) => {
      const conexao = new WebSocket(enderecos.lista);
      ws = conexao;
      const prazo = setTimeout(() => conexao.close(), PRAZO_MS);
      conexao.onmessage = ({ data }) => {
        let m: Mensagem;
        try {
          m = JSON.parse(String(data)) as Mensagem;
        } catch {
          return conexao.close();
        }
        if (m.type === 'auth_required') conexao.send(JSON.stringify({ type: 'auth', access_token: token }));
        else if (m.type === 'auth_invalid') conexao.close();
        else if (m.type === 'auth_ok') {
          clearTimeout(prazo);
          Promise.all(['user_added', 'user_updated', 'user_removed'].map((aviso) => pedir('subscribe_events', { event_type: aviso }))).then(() => pronto(), falhou);
        } else if (m.type === 'event') for (const ms of APOS_AVISO_MS) depois(ms, tentar);
        else if (m.type === 'result') {
          const r = respostas.get(m.id!);
          if (m.success) r?.pronto(m.result);
          else r?.falhou(new Error('O Home Assistant recusou o pedido.'));
        }
      };
      conexao.onerror = () => conexao.close();
      conexao.onclose = () => {
        clearTimeout(prazo);
        const erro = new Error('Sem conexão com o Home Assistant.');
        for (const r of [...respostas.values()]) r.falhou(erro);
        falhou(erro);
        pronta = undefined;
        if (!parado) depois(Math.min(2_000 * 2 ** falhas++, ESPERA_MAX_MS), tentar);
      };
    }));
  }

  /** Pedidos ao mesmo tempo dividem a mesma leitura. */
  function sincronizar(): Promise<void> {
    return (lendo ??= (async () => {
      await conectar();
      await gravarUsuarios(db, lerLista(await pedir('config/auth/list')), emailDoAdmin);
      falhas = 0;
      if (avisou) console.log('Usuários do Home Assistant lidos de novo.');
      avisou = false;
    })().finally(() => (lendo = undefined)));
  }

  function tentar() {
    if (parado) return;
    sincronizar().catch((erro: unknown) => {
      // Um aviso por queda, e não um a cada tentativa. Valem os usuários já conhecidos.
      if (!avisou && !parado) console.warn(`Não foi possível ler os usuários do Home Assistant: ${(erro as Error).message} O sistema tenta de novo sozinho.`);
      avisou = true;
    });
  }

  let periodico: NodeJS.Timeout | undefined;
  return {
    sincronizar,
    async conferirSenha(login: string, senha: string) {
      const r = await fetch(enderecos.senha, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ username: login, password: senha }),
        signal: AbortSignal.timeout(PRAZO_MS),
      });
      await r.body?.cancel();
      if (r.status === 401) return false;
      if (!r.ok) throw new Error(`O Home Assistant não conferiu a senha (${r.status}).`);
      return true;
    },
    iniciar() {
      tentar();
      periodico = setInterval(tentar, RELER_MS);
    },
    /** Espera a leitura em andamento, para o banco poder fechar. */
    async parar() {
      parado = true;
      clearInterval(periodico);
      relogios.forEach(clearTimeout);
      ws?.close();
      await lendo?.catch(() => undefined);
    },
  } satisfies ContasHa & Record<string, unknown>;
}
