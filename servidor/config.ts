import { z } from 'zod';
import { ehIpInterno } from '../compartilhado/rede.ts';

z.config(z.locales.pt());

const LOCAIS = ['localhost', '127.0.0.1'];

const hostDe = (url: string) => new URL(url).hostname;

const texto = z.string().trim();
const Ambiente = z
  .object({
    APP_URL: z.url().default('http://localhost:3000'),
    BETTER_AUTH_SECRET: texto.min(32, 'BETTER_AUTH_SECRET precisa ter 32 caracteres ou mais.'),
    ADMIN_EMAIL: z.email('Informe um e-mail válido em ADMIN_EMAIL.').toLowerCase(),
    GOOGLE_CLIENT_ID: texto.optional(),
    GOOGLE_CLIENT_SECRET: texto.optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: texto.optional(),
    DB_PATH: texto.default('dados/gestao3d.sqlite'),
    CONFIAR_PROXY: z.enum(['0', '1']).default('0'),
  })
  .refine((e) => Boolean(e.GOOGLE_CLIENT_ID) === Boolean(e.GOOGLE_CLIENT_SECRET), {
    message: 'Preencha GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET juntos.',
  })
  .refine((e) => e.APP_URL.startsWith('https://') || LOCAIS.includes(hostDe(e.APP_URL)) || ehIpInterno(hostDe(e.APP_URL)), {
    message: 'APP_URL precisa usar https fora deste computador e da rede interna.',
  })
  // O servidor não atende https sozinho. Sem isto, todos teriam o IP do proxy e dividiriam o limite de tentativas.
  .refine((e) => !e.APP_URL.startsWith('https://') || e.CONFIAR_PROXY === '1', {
    message: 'Com https, use CONFIAR_PROXY=1 e deixe a porta do servidor acessível só pelo proxy.',
  });

export interface Config {
  appUrl: string;
  https: boolean;
  segredo: string;
  adminEmail: string;
  google: { clientId: string; clientSecret: string } | null;
  porta: number;
  host: string;
  banco: string;
  confiarProxy: boolean;
  /** Preenchido só por `ha.ts`: nenhuma variável de ambiente liga este modo. */
  homeAssistant: { pastaCopias: string; portaPainel: number } | null;
}

export function lerConfig(env: Record<string, string | undefined> = process.env): Config {
  const preenchidas = Object.fromEntries(Object.entries(env).filter(([, v]) => v?.trim()));
  const lido = Ambiente.safeParse(preenchidas);
  if (!lido.success) {
    const itens = lido.error.issues.map((i) => `- ${[...i.path, i.message].join(' ')}`);
    throw new Error(`Configuração inválida:\n${itens.join('\n')}`);
  }
  const e = lido.data;
  const redeInterna = e.APP_URL.startsWith('http://') && ehIpInterno(hostDe(e.APP_URL));
  return {
    appUrl: new URL(e.APP_URL).origin,
    https: e.APP_URL.startsWith('https://'),
    segredo: e.BETTER_AUTH_SECRET,
    adminEmail: e.ADMIN_EMAIL,
    google:
      // O Google não aceita voltar para um IP: na rede interna, só e-mail e senha.
      !redeInterna && e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
        ? { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET }
        : null,
    porta: e.PORT,
    // Na rede interna, atende só no IP informado, e não em todas as redes do computador.
    host: e.HOST ?? (redeInterna ? hostDe(e.APP_URL) : '127.0.0.1'),
    banco: e.DB_PATH,
    confiarProxy: e.CONFIAR_PROXY === '1',
    homeAssistant: null,
  };
}
