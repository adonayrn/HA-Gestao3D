import { type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { type Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { z } from 'zod';
import type { OpcoesLogin, RegistroAuditoria, Saude, Usuario as UsuarioDaTela } from '../compartilhado/respostas.ts';
import * as acessos from './acessos.ts';
import type { Auth } from './auth.ts';
import { type Banco, ErroNegocio } from './banco.ts';
import { type Bambu, SEM_BAMBU } from './bambu/acompanhamento.ts';
import * as conexoes from './bambu/conexoes.ts';
import * as impressoes from './bambu/impressoes.ts';
import { mascarar } from './bambu/nuvem.ts';
import { REAIS } from './bambu/tipos.ts';
import type { Config } from './config.ts';
import { doPainel, ipDoPainel, origemDoPainel, usuarioDoPainel } from './painel.ts';
import { type ContasHa, usuarioPorId, usuarioPorLogin } from './usuarios-ha.ts';
import * as copia from './copia.ts';
import * as calculos from './calculos.ts';
import * as estoque from './estoque.ts';
import * as impressao from './impressao.ts';

type Usuario = estoque.Autor & { papel: acessos.Papel };
type Ambiente = { Bindings: HttpBindings; Variables: { usuario: Usuario } };
type Ctx = Context<Ambiente>;

/** Só estas rotas da biblioteca de login ficam expostas. */
const ROTAS_LOGIN = new Set([
  'POST /api/auth/sign-in/email',
  'POST /api/auth/sign-in/social',
  'GET /api/auth/callback/google',
  'POST /api/auth/sign-out',
  'POST /api/auth/revoke-sessions',
]);

/** Agrupa IPv6 pela rede /64, porque um único cliente controla todos os endereços dela. */
export function redeDoIp(ip: string): string {
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1];
  if (v4 || !ip.includes(':')) return v4 ?? ip;
  const [inicio = '', fim] = ip.toLowerCase().split('::');
  const grupos = inicio ? inicio.split(':') : [];
  if (fim !== undefined) {
    const finais = fim ? fim.split(':') : [];
    while (grupos.length + finais.length < 8) grupos.push('0');
    grupos.push(...finais);
  }
  return grupos.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':');
}

const MAX_CHAVES = 10_000;

function criarLimitador(maximo: number, janelaMs = 60_000, espera = 'um minuto') {
  const contagem = new Map<string, { n: number; fim: number }>();
  return (chave: string) => {
    const agora = Date.now();
    const atual = contagem.get(chave);
    if (!atual || atual.fim <= agora) {
      // Recolocada no fim, a primeira chave do mapa é sempre a mais antiga.
      contagem.delete(chave);
      if (contagem.size >= MAX_CHAVES) contagem.delete(contagem.keys().next().value!);
      contagem.set(chave, { n: 1, fim: agora + janelaMs });
    } else if (++atual.n > maximo) {
      throw new ErroNegocio(`Muitas tentativas. Aguarde ${espera} e tente de novo.`, 429);
    }
  };
}

async function corpo<S extends z.ZodType>(c: Ctx, esquema: S): Promise<z.output<S>> {
  const json: unknown = await c.req.json().catch(() => {
    throw new ErroNegocio('Dados inválidos.');
  });
  return validar(esquema, json);
}

function validar<S extends z.ZodType>(esquema: S, valor: unknown): z.output<S> {
  const lido = esquema.safeParse(valor);
  if (lido.success) return lido.data;
  const { message, path } = lido.error.issues[0]!;
  throw new ErroNegocio(message.endsWith('.') ? message : `${path.join('.')}: ${message}`);
}

const grandeDemais = (c: Context) => c.json({ erro: 'Dados grandes demais.' }, 413);
/** Única rota que recebe arquivo. O limite maior dela só vale depois do login. */
const enviaStl = (c: Context) => ['PUT', 'POST'].includes(c.req.method) && /^\/api\/pecas\/\d+\/stl$/.test(c.req.path);

/** No Home Assistant, o campo `email` traz o nome de usuário. */
const LoginHa = z.object({ email: z.string().trim().min(1, 'Informe o usuário do Home Assistant.').max(200), senha: z.string().min(1, 'Informe a senha.').max(128) });
const SEM_HA = 'O Home Assistant não respondeu. Tente de novo em um minuto.';
const NO_HA = 'Os acessos são gerenciados no Home Assistant, em Configurações > Pessoas.';

const Id = z.coerce.number().int().positive();
const idDe = (c: Ctx) => validar(Id, c.req.param('id'));

export function criarApp(cfg: Config, db: Banco, auth: Auth, bambu: Bambu = SEM_BAMBU, contas?: Pick<ContasHa, 'sincronizar'>) {
  const app = new Hono<Ambiente>();
  const limiteGeral = criarLimitador(300);
  const limiteSenha = criarLimitador(10);
  const QUINZE_MIN = 15 * 60_000;
  // A Bambu bloqueia contas por excesso de tentativas.
  const limiteCodigo = criarLimitador(3, QUINZE_MIN, '15 minutos');
  const limiteLogin = criarLimitador(5, QUINZE_MIN, '15 minutos');
  const limiteConexao = criarLimitador(6, 10 * 60_000, '10 minutos');

  const noPainel = (c: Context) => doPainel(c, cfg);
  const ipDe = (c: Ctx) => {
    if (noPainel(c)) return ipDoPainel(c);
    // Atrás do proxy, só o último endereço foi escrito por ele; os anteriores podem ser forjados.
    const encaminhado = cfg.confiarProxy ? c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() : undefined;
    return encaminhado || c.env?.incoming?.socket.remoteAddress || '127.0.0.1';
  };

  const comHa = cfg.homeAssistant !== null;
  const soForaDoHa = () => {
    if (comHa) throw new ErroNegocio(NO_HA, 409);
  };
  let ultimaBusca = 0;
  let busca: Promise<void> | undefined;
  /** Quem ainda não é conhecido pode ter acabado de ser criado: a lista é lida de novo, no máximo a cada 5 segundos. */
  async function procurar(buscar: () => { email: string; nome: string } | undefined) {
    const achado = buscar();
    if (achado || !contas) return achado;
    // As telas fazem vários pedidos juntos: todos esperam a mesma leitura.
    if (!busca) {
      if (Date.now() - ultimaBusca < 5_000) return undefined;
      ultimaBusca = Date.now();
      busca = contas.sincronizar().finally(() => (busca = undefined));
    }
    await busca.catch(() => {
      throw new ErroNegocio(SEM_HA, 503);
    });
    return buscar();
  }
  /** Nome desconhecido segue com um e-mail que não existe, para a recusa ser igual à de senha errada. */
  const emailDoLogin = async (login: string) => (await procurar(() => usuarioPorLogin(db, login)))?.email ?? 'ninguem@ha.invalid';

  app.onError((erro, c) => {
    if (erro instanceof ErroNegocio) return c.json({ erro: erro.message, codigo: erro.codigo }, erro.status);
    console.error(erro);
    return c.json({ erro: 'Algo deu errado no servidor. Tente de novo.' }, 500);
  });

  const cabecalhos = (painel: boolean) =>
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        // O painel é do mesmo endereço do Home Assistant. Fora dele, nenhuma página exibe o sistema.
        frameAncestors: [painel ? "'self'" : "'none'"],
        formAction: ["'self'"],
      },
      xFrameOptions: painel ? 'SAMEORIGIN' : 'DENY',
      referrerPolicy: 'no-referrer',
      strictTransportSecurity: cfg.https ? 'max-age=31536000; includeSubDomains' : false,
      permissionsPolicy: { camera: [], microphone: [], geolocation: [] },
    });
  const [diretos, doHa] = [cabecalhos(false), cabecalhos(true)];
  app.use((c, next) => (noPainel(c) ? doHa : diretos)(c, next));

  app.get('/api/saude', (c) => c.json({ ok: true } satisfies Saude));

  const limitePadrao = bodyLimit({ maxSize: 64 * 1024, onError: grandeDemais });
  app.use('/api/*', (c, next) => (enviaStl(c) ? next() : limitePadrao(c, next)));
  app.use('/api/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    limiteGeral(redeDoIp(ipDe(c)));
    // Proteção contra CSRF: gravações só da própria tela, em JSON ou, no envio de arquivo 3D, em binário.
    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      const tipo = c.req.header('content-type')?.split(';')[0]?.trim();
      const esperado = enviaStl(c) ? 'application/octet-stream' : 'application/json';
      const daTela = noPainel(c) ? origemDoPainel(c) : c.req.header('origin') === cfg.appUrl;
      if (!daTela || tipo !== esperado) throw new ErroNegocio('Origem não permitida.', 403);
    }
    await next();
  });

  // ---------- Público ----------

  app.get('/api/opcoes-login', (c) => c.json({ google: cfg.google !== null, homeAssistant: comHa, painel: noPainel(c) } satisfies OpcoesLogin));

  app.all('/api/auth/*', async (c) => {
    // No painel não há sessão: quem entra é quem está no Home Assistant.
    if (noPainel(c) || !ROTAS_LOGIN.has(`${c.req.method} ${c.req.path}`)) throw new ErroNegocio('Rota não encontrada.', 404);
    const headers = new Headers(c.req.raw.headers);
    headers.set('x-ip-cliente', ipDe(c));
    let body = c.req.method === 'GET' ? undefined : await c.req.text();
    if (comHa && c.req.path === '/api/auth/sign-in/email') {
      const { email, password } = (await c.req.json().catch(() => ({}))) as { email?: unknown; password?: unknown };
      const dados = validar(LoginHa, { email, senha: password });
      body = JSON.stringify({ email: await emailDoLogin(dados.email), password: dados.senha });
      headers.delete('content-length');
    }
    const url = new URL(c.req.url);
    const resposta = await auth.handler(
      new Request(`${cfg.appUrl}${url.pathname}${url.search}`, { method: c.req.method, headers, body }),
    );
    if (resposta.status === 503) throw new ErroNegocio(SEM_HA, 503);
    if (c.req.path !== '/api/auth/sign-in/email' || !resposta.ok) return resposta;
    // O corpo traz o código da sessão, que fica só no cookie, fora do alcance da tela.
    const limpos = new Headers(resposta.headers);
    limpos.delete('content-length');
    return new Response(JSON.stringify({ ok: true }), { headers: limpos });
  });

  app.post('/api/acesso/definir-senha', async (c) => {
    soForaDoHa();
    limiteSenha(redeDoIp(ipDe(c)));
    await acessos.definirSenha(db, auth, await corpo(c, acessos.DefinirSenha));
    return c.json({ ok: true });
  });

  // ---------- Exige login ----------

  app.use('/api/*', async (c, next) => {
    if (noPainel(c)) {
      const id = usuarioDoPainel(c);
      const pessoa = id ? await procurar(() => usuarioPorId(db, id)) : undefined;
      const papelNoHa = pessoa && acessos.papelDe(db, pessoa.email);
      if (!papelNoHa) throw new ErroNegocio('O Home Assistant não informou quem você é.', 401);
      c.set('usuario', { nome: pessoa.nome, email: pessoa.email, papel: papelNoHa });
      return next();
    }
    const sessao = await auth.api.getSession({ headers: c.req.raw.headers });
    // O papel é lido a cada requisição: remover alguém tem efeito imediato.
    const papel = sessao && acessos.papelDe(db, sessao.user.email);
    if (!papel) throw new ErroNegocio('Entre no sistema para continuar.', 401);
    c.set('usuario', { nome: sessao.user.name, email: sessao.user.email, papel });
    await next();
  });

  app.get('/api/eu', (c) => c.json({ ...c.get('usuario'), ...(comHa && { homeAssistant: true, painel: noPainel(c) }) } satisfies UsuarioDaTela));

  app.get('/api/locais', (c) => c.json(estoque.listarLocais(db)));
  app.post('/api/locais', async (c) =>
    c.json(await estoque.criarLocal(db, c.get('usuario'), await corpo(c, estoque.DadosLocal)), 201),
  );
  app.put('/api/locais/:id', async (c) => {
    await estoque.editarLocal(db, c.get('usuario'), idDe(c), await corpo(c, estoque.DadosLocal));
    return c.json({ ok: true });
  });
  app.delete('/api/locais/:id', async (c) => {
    await estoque.excluirLocal(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });

  app.get('/api/filamentos', (c) => c.json(estoque.listarFilamentos(db)));
  app.post('/api/filamentos', async (c) =>
    c.json(await estoque.criarFilamento(db, c.get('usuario'), await corpo(c, estoque.NovoFilamento)), 201),
  );
  app.put('/api/filamentos/:id', async (c) => {
    await estoque.editarFilamento(db, c.get('usuario'), idDe(c), await corpo(c, estoque.DadosFilamento));
    return c.json({ ok: true });
  });

  app.get('/api/pecas', (c) => c.json(estoque.listarPecas(db)));
  app.post('/api/pecas', async (c) =>
    c.json(await estoque.criarPeca(db, c.get('usuario'), await corpo(c, estoque.DadosPeca)), 201),
  );
  app.put('/api/pecas/:id', async (c) => {
    await estoque.editarPeca(db, c.get('usuario'), idDe(c), await corpo(c, estoque.DadosPeca));
    return c.json({ ok: true });
  });
  app.delete('/api/pecas/:id', async (c) => {
    await estoque.excluirPeca(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });

  app.put('/api/pecas/:id/pasta', async (c) => {
    await estoque.moverPeca(db, idDe(c), await corpo(c, estoque.PastaDaPeca));
    return c.json({ ok: true });
  });

  app.get('/api/pastas', (c) => c.json(estoque.listarPastas(db)));
  app.post('/api/pastas', async (c) =>
    c.json(await estoque.criarPasta(db, c.get('usuario'), await corpo(c, estoque.DadosPasta)), 201),
  );
  app.put('/api/pastas/:id', async (c) => {
    await estoque.renomearPasta(db, c.get('usuario'), idDe(c), await corpo(c, estoque.DadosPasta));
    return c.json({ ok: true });
  });
  app.delete('/api/pastas/:id', async (c) => {
    await estoque.excluirPasta(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });

  // POST faz o mesmo: é o que o painel do Home Assistant repassa sem limite de 16 MB.
  app.on(
    ['PUT', 'POST'],
    '/api/pecas/:id/stl',
    bodyLimit({ maxSize: estoque.STL_MAX_BYTES, onError: (c) => c.json({ erro: 'O arquivo 3D pode ter até 50 MB.' }, 413) }),
    async (c) => {
      let nome: string;
      try {
        nome = decodeURIComponent(c.req.header('x-nome-arquivo') ?? '');
      } catch {
        throw new ErroNegocio('Nome de arquivo inválido.');
      }
      await estoque.salvarStl(db, c.get('usuario'), idDe(c), nome, Buffer.from(await c.req.arrayBuffer()));
      return c.json({ ok: true });
    },
  );
  app.get('/api/pecas/:id/stl', (c) => {
    const { arquivo, conteudo } = estoque.lerStl(db, idDe(c));
    const nome = encodeURIComponent(arquivo).replace(/['()*]/g, (s) => `%${s.charCodeAt(0).toString(16).toUpperCase()}`);
    return c.body(conteudo, 200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename*=UTF-8''${nome}`,
    });
  });
  app.put('/api/pecas/:id/miniatura', async (c) => {
    await estoque.salvarMiniatura(db, idDe(c), await corpo(c, estoque.Miniatura));
    return c.json({ ok: true });
  });
  // O endereço muda junto com a imagem, por isso o navegador pode guardá-la.
  app.get('/api/pecas/:id/miniatura', (c) =>
    c.body(estoque.lerMiniatura(db, idDe(c)), 200, { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=86400' }),
  );
  app.delete('/api/pecas/:id/stl', async (c) => {
    await estoque.removerStl(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });

  app.get('/api/movimentacoes', (c) => {
    const filtro = validar(estoque.FiltroMovimentacoes, c.req.query());
    return c.json(estoque.listarMovimentacoes(db, filtro));
  });
  app.post('/api/movimentacoes', async (c) =>
    c.json(await estoque.movimentar(db, c.get('usuario'), await corpo(c, estoque.NovaMovimentacao)), 201),
  );
  app.post('/api/movimentacoes/consumos', async (c) =>
    c.json(await estoque.consumirVarios(db, c.get('usuario'), await corpo(c, estoque.NovosConsumos)), 201),
  );
  app.post('/api/movimentacoes/:id/estorno', async (c) =>
    c.json((await estoque.estornar(db, c.get('usuario'), idDe(c)))[0], 201),
  );
  app.post('/api/movimentacoes/estornos', async (c) =>
    c.json(await estoque.estornar(db, c.get('usuario'), ...(await corpo(c, estoque.Estornos)).ids), 201),
  );

  app.get('/api/impressoras', (c) => c.json(calculos.listarImpressoras(db)));
  app.post('/api/impressoras/:id/rolos', async (c) =>
    c.json(await impressao.montarRolo(db, c.get('usuario'), idDe(c), await corpo(c, impressao.Montagem)), 201),
  );
  app.post('/api/impressoras/:id/retirada', async (c) =>
    c.json(await impressao.retirarRolo(db, c.get('usuario'), idDe(c), await corpo(c, impressao.Retirada)), 201),
  );
  app.post('/api/impressoras/:id/consumo', async (c) =>
    c.json(await impressao.registrarImpressao(db, c.get('usuario'), idDe(c), await corpo(c, impressao.Impressao)), 201),
  );
  app.get('/api/impressoras/:id/ao-vivo', (c) => c.json(bambu.acompanhamento.aoVivo(calculos.obterImpressora(db, idDe(c)).id)));
  app.get('/api/impressoes/pendentes', (c) => c.json(impressoes.listarPendentes(db, bambu.acompanhamento.lendoPeso)));
  app.post('/api/impressoes/:id/consumo', async (c) =>
    c.json(await impressoes.registrar(db, c.get('usuario'), idDe(c), await corpo(c, impressoes.Registro)), 201),
  );
  app.post('/api/impressoes/:id/descarte', async (c) => {
    await impressoes.descartar(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });
  app.get('/api/calculos', (c) => c.json(calculos.listarCalculos(db, c.get('usuario'))));
  app.post('/api/calculos', async (c) =>
    c.json(await calculos.salvarCalculo(db, c.get('usuario'), await corpo(c, calculos.NovoCalculo)), 201),
  );
  app.delete('/api/calculos/:id', async (c) => {
    await calculos.excluirCalculo(db, c.get('usuario'), idDe(c));
    return c.json({ ok: true });
  });

  app.get('/api/configuracao', (c) => c.json(estoque.lerConfiguracao(db)));

  // ---------- Exige administrador ----------

  app.use('/api/admin/*', async (c, next) => {
    if (c.get('usuario').papel !== 'admin') throw new ErroNegocio('Só administradores podem fazer isso.', 403);
    await next();
  });
  app.put('/api/admin/configuracao', async (c) => {
    await estoque.salvarConfiguracao(db, c.get('usuario'), await corpo(c, estoque.Configuracao));
    return c.json({ ok: true });
  });
  app.post('/api/admin/impressoras', async (c) =>
    c.json(await calculos.criarImpressora(db, c.get('usuario'), await corpo(c, calculos.DadosImpressora)), 201),
  );
  app.put('/api/admin/impressoras/:id', async (c) => {
    await calculos.editarImpressora(db, c.get('usuario'), idDe(c), await corpo(c, calculos.DadosImpressora));
    return c.json({ ok: true });
  });
  app.delete('/api/admin/impressoras/:id', async (c) => {
    const id = idDe(c);
    await calculos.excluirImpressora(db, c.get('usuario'), id, validar(calculos.Exclusao, c.req.query()));
    await bambu.acompanhamento.reiniciar(id);
    return c.json({ ok: true });
  });

  // Conexão com a impressora Bambu Lab.
  const CONEXAO = '/api/admin/impressoras/:id/conexao';
  const impressoraDe = (c: Ctx) => calculos.obterImpressora(db, idDe(c)).id;
  const listarDaConta = (id: number, acesso: string) => {
    limiteConexao(`lista:${id}`);
    return bambu.nuvem.impressoras(acesso);
  };
  app.get(CONEXAO, (c) => {
    const id = impressoraDe(c);
    const { local, ...resto } = conexoes.lerConexao(db, cfg.segredo, id);
    return c.json({ ...resto, local: { ...local, certificadoNovo: bambu.acompanhamento.certificadoNovo(id) } });
  });
  app.put(CONEXAO, async (c) => {
    const id = impressoraDe(c);
    const dados = await corpo(c, conexoes.DadosConexao);
    if (dados.modo === 'nuvem') {
      const { acesso, serie } = conexoes.acessoNuvem(db, cfg.segredo, id);
      if (dados.serie !== serie && !(await listarDaConta(id, acesso)).some((i) => i.serie === dados.serie)) {
        throw new ErroNegocio('Esta impressora não está na conta conectada.');
      }
    }
    const proprios = (bambu.enderecosProprios ?? REAIS.enderecosProprios)();
    await conexoes.salvarConexao(db, cfg.segredo, c.get('usuario'), id, dados, proprios);
    await bambu.acompanhamento.reiniciar(id);
    return c.json({ ok: true });
  });
  app.delete(`${CONEXAO}/codigo`, async (c) => {
    const id = impressoraDe(c);
    await conexoes.removerCodigo(db, c.get('usuario'), id);
    await bambu.acompanhamento.reiniciar(id);
    return c.json({ ok: true });
  });
  app.post(`${CONEXAO}/teste`, async (c) => {
    const id = impressoraDe(c);
    limiteConexao(`teste:${id}`);
    return c.json(await bambu.acompanhamento.testar(id));
  });
  app.post(`${CONEXAO}/certificado`, async (c) => {
    const id = impressoraDe(c);
    const { digital } = await corpo(c, conexoes.Certificado);
    if (bambu.acompanhamento.certificadoNovo(id) !== digital) {
      throw new ErroNegocio('O certificado mudou de novo. Teste a conexão outra vez.', 409);
    }
    await conexoes.confirmarCertificado(db, c.get('usuario'), id, digital);
    await bambu.acompanhamento.reiniciar(id);
    return c.json({ ok: true });
  });
  app.post(`${CONEXAO}/nuvem/codigo`, async (c) => {
    impressoraDe(c);
    const { email } = await corpo(c, conexoes.PedidoCodigo);
    limiteCodigo(`usuario:${c.get('usuario').email}`);
    limiteCodigo(`conta:${email.toLowerCase()}`);
    await bambu.nuvem.enviarCodigo(email);
    return c.json({ ok: true });
  });
  app.post(`${CONEXAO}/nuvem/login`, async (c) => {
    const id = impressoraDe(c);
    const { email, codigo } = await corpo(c, conexoes.LoginNuvem);
    limiteLogin(`usuario:${c.get('usuario').email}`);
    limiteLogin(`conta:${email.toLowerCase()}`);
    const { acesso, expiraEm, usuario } = await bambu.nuvem.entrar(email, codigo);
    const conta = { acesso, expiraEm, usuario, email: mascarar(email) };
    await conexoes.salvarConta(db, cfg.segredo, c.get('usuario'), id, conta);
    // Renovar o acesso retoma a leitura, sem mudar o modo.
    if (conexoes.lerConexao(db, cfg.segredo, id).modo === 'nuvem') await bambu.acompanhamento.reiniciar(id);
    return c.json({ email: conta.email, expiraEm, impressoras: await bambu.nuvem.impressoras(acesso) }, 201);
  });
  app.get(`${CONEXAO}/nuvem/impressoras`, async (c) => {
    const id = impressoraDe(c);
    return c.json(await listarDaConta(id, conexoes.acessoNuvem(db, cfg.segredo, id).acesso));
  });
  app.delete(`${CONEXAO}/nuvem`, async (c) => {
    const id = impressoraDe(c);
    await conexoes.desconectarConta(db, c.get('usuario'), id);
    await bambu.acompanhamento.reiniciar(id);
    return c.json({ ok: true });
  });

  app.get('/api/admin/acessos', (c) => c.json(acessos.listarAcessos(db, comHa)));
  app.on(['POST', 'DELETE'], ['/api/admin/acessos', '/api/admin/acessos/*'], async (_, next) => {
    soForaDoHa();
    await next();
  });
  app.post('/api/admin/acessos', async (c) =>
    c.json(await acessos.autorizar(db, c.get('usuario').email, await corpo(c, acessos.NovoAcesso)), 201),
  );
  app.delete('/api/admin/acessos/:id', async (c) => {
    await acessos.removerAcesso(db, c.get('usuario').email, cfg.adminEmail, idDe(c));
    return c.json({ ok: true });
  });
  app.post('/api/admin/acessos/:id/link', async (c) =>
    c.json(await acessos.gerarLinkPorId(db, c.get('usuario').email, cfg.adminEmail, cfg.appUrl, idDe(c)), 201),
  );
  const pastaHa = cfg.homeAssistant?.pastaCopias;
  app.get('/api/admin/copia', async (c) => c.json(await copia.lerCopia(db, pastaHa)));
  app.put('/api/admin/copia', async (c) => {
    await copia.salvarCopia(db, c.get('usuario'), await corpo(c, copia.DadosCopia), pastaHa);
    return c.json({ ok: true });
  });
  app.post('/api/admin/copia/agora', async (c) => {
    await copia.copiarAgora(db, c.get('usuario'), pastaHa);
    return c.json({ ok: true });
  });
  app.get('/api/admin/auditoria', (c) =>
    c.json(
      db
        .prepare(
          `SELECT a.id, COALESCE(h.nome, a.usuario_email) AS email, a.acao, a.detalhe, a.criado_em AS criadoEm
           FROM auditoria a LEFT JOIN usuario_ha h ON h.email = a.usuario_email ORDER BY a.id DESC LIMIT 100`,
        )
        .all() as unknown as RegistroAuditoria[],
    ),
  );

  app.all('/api/*', () => {
    throw new ErroNegocio('Rota não encontrada.', 404);
  });

  if (cfg.homeAssistant) {
    // O login só aceita o endereço configurado. Quem abre por outro nome, como homeassistant.local, é levado a ele.
    const { host } = new URL(cfg.appUrl);
    app.use('*', async (c, next) => {
      if (noPainel(c) || !['GET', 'HEAD'].includes(c.req.method) || new URL(c.req.url).host === host) return next();
      c.header('Cache-Control', 'no-store');
      return c.redirect(`${cfg.appUrl}/`, 302);
    });
  }
  app.use('*', serveStatic({ root: './dist' }));
  return app;
}
