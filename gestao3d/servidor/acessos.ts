import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Acesso } from '../compartilhado/respostas.ts';
import type { Auth } from './auth.ts';
import { agora, auditar, type Banco, ErroNegocio, transacao } from './banco.ts';

export type Papel = 'admin' | 'usuario';

export const NovoAcesso = z.object({
  email: z.email('Informe um e-mail válido.').max(254).toLowerCase(),
  papel: z.enum(['admin', 'usuario']),
});

export const DefinirSenha = z.object({
  token: z.string().min(20).max(100),
  nome: z.string().trim().min(2, 'Informe seu nome.').max(80),
  senha: z
    .string()
    .min(12, 'A senha precisa ter 12 caracteres ou mais.')
    .max(128, 'A senha pode ter até 128 caracteres.'),
});

const VALIDADE_LINK_MS = 24 * 60 * 60 * 1000;
const resumo = (token: string) => createHash('sha256').update(token).digest('hex');

export function papelDe(db: Banco, email: string): Papel | null {
  const linha = db.prepare('SELECT papel FROM autorizado WHERE email = ?').get(email.toLowerCase());
  return (linha?.papel as Papel | undefined) ?? null;
}

/** O e-mail de ADMIN_EMAIL é sempre administrador. */
export function garantirAdmin(db: Banco, email: string) {
  db.prepare(
    `INSERT INTO autorizado (email, papel, criado_em) VALUES (?, 'admin', ?)
     ON CONFLICT (email) DO UPDATE SET papel = 'admin'`,
  ).run(email, agora());
}

/** Com `doHa`, o e-mail dá lugar ao nome de usuário do Home Assistant. */
export function listarAcessos(db: Banco, doHa = false): Acesso[] {
  if (doHa) {
    return db
      .prepare(
        `SELECT a.id, h.login AS email, a.papel, h.nome FROM autorizado a JOIN usuario_ha h ON h.email = a.email
         ORDER BY h.nome COLLATE NOCASE`,
      )
      .all() as unknown as Acesso[];
  }
  return db
    .prepare(
      `SELECT a.id, a.email, a.papel, a.criado_em AS criadoEm, u.name AS nome
       FROM autorizado a LEFT JOIN user u ON u.email = a.email ORDER BY a.email`,
    )
    .all() as unknown as Acesso[];
}

function acessoPorId(db: Banco, id: number) {
  const linha = db.prepare('SELECT email, papel FROM autorizado WHERE id = ?').get(id);
  if (!linha) throw new ErroNegocio('Acesso não encontrado.', 404);
  return linha as { email: string; papel: Papel };
}

export function autorizar(db: Banco, admin: string, dados: z.infer<typeof NovoAcesso>) {
  return transacao(db, () => {
    if (papelDe(db, dados.email)) throw new ErroNegocio('Este e-mail já está autorizado.', 409);
    const { lastInsertRowid } = db
      .prepare('INSERT INTO autorizado (email, papel, criado_em) VALUES (?, ?, ?)')
      .run(dados.email, dados.papel, agora());
    auditar(db, admin, 'Autorizou acesso', `${dados.email} (${dados.papel})`);
    return { id: Number(lastInsertRowid) };
  });
}

/** Apaga a autorização, a conta e as sessões. O histórico guarda nome e e-mail. */
export function apagarConta(db: Banco, email: string) {
  const usuario = db.prepare('SELECT id FROM user WHERE email = ?').get(email) as { id: string } | undefined;
  if (usuario) {
    db.prepare('DELETE FROM session WHERE userId = ?').run(usuario.id);
    db.prepare('DELETE FROM account WHERE userId = ?').run(usuario.id);
    db.prepare('DELETE FROM user WHERE id = ?').run(usuario.id);
  }
  db.prepare('DELETE FROM autorizado WHERE email = ?').run(email);
}

export function removerAcesso(db: Banco, admin: string, adminPrincipal: string, id: number) {
  return transacao(db, () => {
    const { email } = acessoPorId(db, id);
    if (email === admin) throw new ErroNegocio('Você não pode remover o próprio acesso.', 409);
    if (email === adminPrincipal) {
      throw new ErroNegocio('O administrador principal só pode ser trocado na configuração do servidor.', 409);
    }
    apagarConta(db, email);
    auditar(db, admin, 'Removeu acesso', email);
  });
}

/** Gera o link de uso único para criar ou redefinir a senha. Só o hash é guardado. */
export function gerarLink(db: Banco, autor: string, appUrl: string, email: string) {
  return transacao(db, () => {
    if (!papelDe(db, email)) throw new ErroNegocio('Este e-mail não está autorizado.', 404);
    const token = randomBytes(32).toString('base64url');
    const expiraEm = new Date(Date.now() + VALIDADE_LINK_MS).toISOString();
    db.prepare(
      `INSERT INTO link_acesso (email, hash, expira_em) VALUES (?, ?, ?)
       ON CONFLICT (email) DO UPDATE SET hash = excluded.hash, expira_em = excluded.expira_em`,
    ).run(email, resumo(token), expiraEm);
    auditar(db, autor, 'Gerou link de acesso', email);
    // Depois do "#" o token não é enviado ao servidor nem aparece em logs.
    return { url: `${appUrl}/#/acesso/${token}`, expiraEm };
  });
}

export async function gerarLinkPorId(db: Banco, admin: string, adminPrincipal: string, appUrl: string, id: number) {
  const { email } = acessoPorId(db, id);
  if (email === adminPrincipal && admin !== adminPrincipal) {
    throw new ErroNegocio('Só o administrador principal pode gerar o próprio link.', 403);
  }
  return gerarLink(db, admin, appUrl, email);
}

export async function definirSenha(db: Banco, auth: Auth, dados: z.infer<typeof DefinirSenha>) {
  const invalido = () => new ErroNegocio('Link inválido ou vencido. Peça um novo ao administrador.', 400);
  const hashLink = resumo(dados.token);
  if (!db.prepare('SELECT 1 FROM link_acesso WHERE hash = ? AND expira_em > ?').get(hashLink, agora())) {
    throw invalido();
  }
  const ctx = await auth.$context;
  const hashSenha = await ctx.password.hash(dados.senha);

  // O link é consumido aqui: dois envios simultâneos não usam o mesmo token.
  const email = await transacao(db, () => {
    const linha = db
      .prepare('DELETE FROM link_acesso WHERE hash = ? AND expira_em > ? RETURNING email')
      .get(hashLink, agora());
    if (!linha) throw invalido();
    auditar(db, linha.email as string, 'Definiu a senha pelo link');
    return linha.email as string;
  });

  const existente = await ctx.internalAdapter.findUserByEmail(email, { includeAccounts: true });
  if (!existente) {
    const novo = await ctx.internalAdapter.createUser(
      { email, name: dados.nome, emailVerified: true },
      { action: 'create-user', method: 'email-password' } as never,
    );
    if (!novo) throw new ErroNegocio('Este e-mail não está mais autorizado.', 403);
    await ctx.internalAdapter.linkAccount({
      userId: novo.id,
      providerId: 'credential',
      accountId: novo.id,
      password: hashSenha,
    });
    return;
  }
  const { user, accounts } = existente;
  if (accounts.some((a) => a.providerId === 'credential')) {
    await ctx.internalAdapter.updatePassword(user.id, hashSenha);
  } else {
    await ctx.internalAdapter.linkAccount({
      userId: user.id,
      providerId: 'credential',
      accountId: user.id,
      password: hashSenha,
    });
  }
  await ctx.internalAdapter.updateUser(user.id, { name: dados.nome, emailVerified: true });
  await ctx.internalAdapter.deleteUserSessions(user.id);
}
