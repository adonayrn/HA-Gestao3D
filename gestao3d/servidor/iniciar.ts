import { serve } from '@hono/node-server';
import { garantirAdmin } from './acessos.ts';
import { criarApp } from './app.ts';
import { criarAuth } from './auth.ts';
import { criarAcompanhamento } from './bambu/acompanhamento.ts';
import { criarNuvem } from './bambu/nuvem.ts';
import { type Dependencias, REAIS } from './bambu/tipos.ts';
import { abrirBanco, type Banco } from './banco.ts';
import type { Config } from './config.ts';
import { agendarCopias } from './copia.ts';
import { enderecosDoHa } from './homeassistant.ts';
import type { criarContas } from './usuarios-ha.ts';

/** Abre o banco e atende. `aoAbrir` roda com o banco pronto, antes de a porta abrir. Com `abrirContas`, os usuários vêm do Home Assistant. */
export async function iniciar(cfg: Config, aoAbrir?: (db: Banco) => Promise<void>, abrirContas?: (db: Banco) => ReturnType<typeof criarContas>) {
  const db = abrirBanco(cfg.banco);
  const contas = abrirContas?.(db);
  const auth = await criarAuth(cfg, db, contas);
  if (!contas) garantirAdmin(db, cfg.adminEmail);
  await aoAbrir?.(db);

  // No contêiner só aparece o IP interno do Docker: os outros endereços do Home Assistant entram aqui.
  const deps: Dependencias = cfg.homeAssistant
    ? { ...REAIS, enderecosProprios: () => [...REAIS.enderecosProprios(), ...enderecosDoHa(cfg.appUrl)] }
    : REAIS;
  const nuvem = criarNuvem(deps);
  const acompanhamento = criarAcompanhamento(db, cfg.segredo, nuvem, deps);
  const app = criarApp(cfg, db, auth, { acompanhamento, nuvem, enderecosProprios: deps.enderecosProprios }, contas);
  const servidor = serve({ fetch: app.fetch, port: cfg.porta, hostname: cfg.host }, () => {
    console.log(`Gestão 3D em ${cfg.appUrl}`);
    if (!cfg.google) console.log('Login com Google desligado: falta a credencial ou o endereço é um IP da rede interna.');
  });
  const servidores = [servidor];
  if (cfg.homeAssistant) servidores.push(serve({ fetch: app.fetch, port: cfg.homeAssistant.portaPainel, hostname: cfg.host }));
  contas?.iniciar();
  acompanhamento.iniciar();
  const pararCopias = agendarCopias(db, cfg.homeAssistant?.pastaCopias);
  for (const sinal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sinal, () => {
      pararCopias();
      // O banco só fecha depois da última gravação do acompanhamento.
      const parado = acompanhamento.parar();
      const fechados = servidores.map((s) => new Promise((pronto) => s.close(pronto)));
      // Um pedido parado no meio não segura a saída: o Docker mata o processo em 10 segundos.
      setTimeout(() => servidores.forEach((s) => 'closeAllConnections' in s && s.closeAllConnections()), 3000).unref();
      void Promise.allSettled([parado, contas?.parar(), ...fechados]).then(() => (db.close(), process.exit(0)));
    });
  }
}
