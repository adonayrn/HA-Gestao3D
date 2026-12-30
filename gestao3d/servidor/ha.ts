// Entrada do app no Home Assistant. Começa como root e passa a `node` antes de abrir o banco e a porta.
import { contarSegredosIlegiveis } from './bambu/conexoes.ts';
import { lerConfig } from './config.ts';
import { importarBanco, largarRoot, lerOpcoes, mensagemDe, NOME_BANCO, prepararPastas, resolverSegredo } from './homeassistant.ts';
import { iniciar } from './iniciar.ts';
import { adminAnterior, criarContas } from './usuarios-ha.ts';

/** A mesma de `ingress_port` no config.yaml. Não é publicada na rede. */
const PORTA_PAINEL = 8099;
const PASTAS = { dados: '/data/gestao3d', copias: '/config/copias', importar: '/config/importar' };

try {
  // Serve só para ler os usuários e conferir senhas. Fora do ambiente, nenhum outro código o alcança.
  const token = process.env.SUPERVISOR_TOKEN;
  delete process.env.SUPERVISOR_TOKEN;
  delete process.env.HASSIO_TOKEN;
  if (process.getuid?.() !== 0) throw new Error('O app precisa começar como root para ler as opções. Gere o pacote de novo e reinstale.');
  if (!token) throw new Error('O Home Assistant não liberou o acesso aos usuários. Atualize o Home Assistant e reinstale o app.');
  const opcoes = lerOpcoes('/data/options.json');
  prepararPastas(PASTAS);
  largarRoot();

  await importarBanco(PASTAS.dados, PASTAS.importar, opcoes.importar_banco);
  const cfg = lerConfig({
    APP_URL: opcoes.endereco,
    // Sem uso aqui: os administradores vêm do Home Assistant.
    ADMIN_EMAIL: opcoes.admin_email || 'ninguem@ha.invalid',
    BETTER_AUTH_SECRET: resolverSegredo(PASTAS.dados, opcoes.segredo),
    HOST: '0.0.0.0',
    PORT: '3000',
    DB_PATH: `${PASTAS.dados}/${NOME_BANCO}`,
    CONFIAR_PROXY: '0',
  });
  await iniciar({ ...cfg, homeAssistant: { pastaCopias: PASTAS.copias, portaPainel: PORTA_PAINEL } }, async (db) => {
    if (contarSegredosIlegiveis(db, cfg.segredo) > 0) {
      console.warn('Os dados de acesso da impressora Bambu foram gravados com outro segredo e precisarão ser informados de novo.');
    }
  }, (db) => criarContas(db, opcoes.admin_email || adminAnterior(db), token));
} catch (erro) {
  console.error(mensagemDe(erro));
  process.exit(1);
}
