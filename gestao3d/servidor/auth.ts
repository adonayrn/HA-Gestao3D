import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { APIError } from 'better-auth/api';
import { verifyPassword } from 'better-auth/crypto';
import { papelDe } from './acessos.ts';
import { auditar, type Banco } from './banco.ts';
import type { Config } from './config.ts';
import { type ContasHa, SENHA_DO_HA } from './usuarios-ha.ts';

const DIA = 60 * 60 * 24;

type Contas = Pick<ContasHa, 'conferirSenha'>;

function opcoes(cfg: Config, db: Banco, contas?: Contas) {
  return {
    appName: 'Gestão 3D',
    baseURL: cfg.appUrl,
    secret: cfg.segredo,
    database: db,
    trustedOrigins: [cfg.appUrl],
    telemetry: { enabled: false },
    onAPIError: { errorURL: `${cfg.appUrl}/` },
    emailAndPassword: {
      enabled: true,
      // Ninguém se cadastra sozinho: a senha é criada pelo link do administrador.
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      password: {
        // No Home Assistant só valem as senhas dele; fora, só as daqui.
        verify: async ({ hash, password }: { hash: string; password: string }) => {
          const doHa = hash.startsWith(SENHA_DO_HA);
          if (doHa !== Boolean(contas)) return false;
          if (!contas) return verifyPassword({ hash, password });
          return contas.conferirSenha(hash.slice(SENHA_DO_HA.length), password).catch((erro: unknown) => {
            console.error((erro as Error).message);
            throw new APIError('SERVICE_UNAVAILABLE');
          });
        },
      },
    },
    socialProviders: cfg.google ? { google: { ...cfg.google, prompt: 'select_account' as const } } : {},
    account: { encryptOAuthTokens: true },
    session: { expiresIn: 7 * DIA, updateAge: DIA },
    rateLimit: {
      enabled: true,
      window: 60,
      max: 60,
      customRules: { '/sign-in/email': { window: 60, max: 5 } },
    },
    advanced: {
      useSecureCookies: cfg.https,
      // Preenchido pelo servidor com o IP real; o valor enviado pelo cliente é descartado.
      ipAddress: { ipAddressHeaders: ['x-ip-cliente'] },
      defaultCookieAttributes: { httpOnly: true, sameSite: 'lax' as const, path: '/' },
    },
    databaseHooks: {
      user: {
        create: {
          // Sem e-mail verificado, uma conta Google poderia se passar por outra pessoa.
          before: async (usuario: { email: string; emailVerified?: boolean }) =>
            usuario.emailVerified === true && papelDe(db, usuario.email) ? undefined : false,
        },
      },
      session: {
        create: {
          before: async (sessao: { userId: string }) => {
            const email = emailDe(db, sessao.userId);
            return email && papelDe(db, email) ? undefined : false;
          },
          after: async (sessao: { userId: string }) => {
            auditar(db, emailDe(db, sessao.userId) ?? '', 'Entrou no sistema');
          },
        },
      },
    },
  };
}

/** E-mail da conta, somente se verificado. */
function emailDe(db: Banco, userId: string): string | undefined {
  const linha = db.prepare('SELECT email FROM user WHERE id = ? AND emailVerified = 1').get(userId);
  return linha?.email as string | undefined;
}

export async function criarAuth(cfg: Config, db: Banco, contas?: Contas) {
  const op = opcoes(cfg, db, contas);
  const { runMigrations } = await getMigrations(op);
  await runMigrations();
  return betterAuth(op);
}

export type Auth = Awaited<ReturnType<typeof criarAuth>>;
