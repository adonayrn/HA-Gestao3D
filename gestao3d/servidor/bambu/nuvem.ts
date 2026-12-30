import type { TLSSocket } from 'node:tls';
import { z } from 'zod';
import { ErroNegocio } from '../banco.ts';
import { corDe, limpar } from './estado.ts';
import { GRAMAS_MAX } from './fatiamento.ts';
import { abrirTls, type Dependencias, type Leitura, type PesoImpressao } from './tipos.ts';

const API = 'https://api.bambulab.com';
const MQTT = 'us.mqtt.bambulab.com';
const PRAZO_MS = 15_000;
const RESPOSTA_MAX = 2 * 1024 * 1024;
const DIA_S = 86_400;
const VALIDADE_PADRAO_S = 90 * DIA_S;
/** Diferença aceita entre o início informado pela nuvem e o que vimos. */
const FOLGA_INICIO_MS = 30 * 60_000;

export const ACESSO_VENCIDO = 'O acesso à nuvem venceu. Conecte a conta de novo.';
// Nenhum destes erros é 401: a tela encerraria a sessão de quem está usando o sistema.
const semResposta = () => new ErroNegocio('A nuvem da Bambu não respondeu. Tente mais tarde.', 409);
const bloqueado = () =>
  new ErroNegocio('A Bambu bloqueou o acesso. O sistema não tenta contornar. Tente mais tarde ou use a rede local.', 409);
const codigoRecusado = () => new ErroNegocio('Código não aceito. Confira o e-mail mais recente ou peça outro.', 400);

export interface ImpressoraNuvem {
  serie: string;
  nome: string;
  modelo: string;
}
export interface Nuvem {
  enviarCodigo(email: string): Promise<void>;
  entrar(email: string, codigo: string): Promise<{ acesso: string; expiraEm: string; usuario: string }>;
  impressoras(acesso: string): Promise<ImpressoraNuvem[]>;
  /** Nulo: a impressão não está na lista da conta. */
  peso(acesso: string, serie: string, l: Pick<Leitura, 'nome' | 'subtaskId'>, inicioEm: string): Promise<PesoImpressao | null>;
}

export const Acesso = z.string().regex(/^[\x21-\x7e]{1,8192}$/);
const Login = z.object({ accessToken: Acesso.optional().catch(undefined), expiresIn: z.coerce.number().optional().catch(undefined), loginType: z.unknown().optional() });
const texto = z.string().nullish().transform((t) => limpar(t ?? '', 120));
/** Só estes campos são lidos: a resposta traz também o código de acesso local, que é descartado aqui. */
const Impressora = z.object({ dev_id: z.string().regex(/^[A-Z0-9]{10,20}$/), name: texto, dev_product_name: texto });
const Gramas = z.coerce.number().min(0).max(GRAMAS_MAX);
const Tarefa = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  deviceId: z.string(),
  title: texto,
  startTime: z.string().max(40).nullish(),
  costTime: z.coerce.number().min(0).max(1e9).nullish().catch(null),
  weight: Gramas.nullish().catch(null),
  amsDetailMapping: z
    .array(
      z.object({
        ams: z.number().int().min(-1).max(255).optional().catch(undefined),
        filamentType: texto,
        targetColor: texto,
        sourceColor: texto,
        weight: Gramas,
      }),
    )
    .max(64)
    .nullish(),
});
/** Itens fora do esperado são ignorados. */
const validos = <S extends z.ZodType>(item: S, itens: unknown) =>
  (Array.isArray(itens) ? itens.slice(0, 200) : []).flatMap((i): z.output<S>[] => {
    const lido = item.safeParse(i);
    return lido.success ? [lido.data] : [];
  });

async function lerTexto(r: Response) {
  const partes: Uint8Array[] = [];
  let total = 0;
  const leitor = r.body?.getReader();
  for (let p = await leitor?.read(); p && !p.done; p = await leitor!.read()) {
    total += p.value.length;
    if (total > RESPOSTA_MAX) {
      await leitor!.cancel();
      throw new Error('Resposta grande demais.');
    }
    partes.push(p.value);
  }
  return Buffer.concat(partes).toString('utf8');
}

interface Pedido {
  acesso?: string;
  corpo?: Record<string, string>;
  /** Erro para a resposta 400 ou 401, conforme o que foi pedido. */
  recusado: () => ErroNegocio;
}

export function criarNuvem(d: Dependencias): Nuvem {
  /** Os erros nunca repetem a resposta da nuvem, que pode ter dados da conta. */
  async function chamar(rota: string, { acesso, corpo, recusado }: Pedido): Promise<Record<string, unknown>> {
    const prazo = new AbortController();
    const cancelar = d.relogio.esperar(() => prazo.abort(), PRAZO_MS);
    let status: number;
    let html: boolean;
    let dados: string;
    try {
      const r = await d.buscar(API + rota, {
        method: corpo ? 'POST' : 'GET',
        headers: { accept: 'application/json', 'content-type': 'application/json', ...(acesso && { authorization: `Bearer ${acesso}` }) },
        body: corpo && JSON.stringify(corpo),
        redirect: 'error',
        signal: prazo.signal,
      });
      status = r.status;
      html = r.headers.get('content-type')?.includes('text/html') ?? false;
      dados = await lerTexto(r);
    } catch {
      throw semResposta();
    } finally {
      cancelar();
    }
    if (html || status === 403 || status === 429) throw bloqueado();
    if (status === 400 || status === 401) throw recusado();
    if (status < 200 || status > 299) throw semResposta();
    try {
      // O envio do código responde sem corpo.
      const json: unknown = JSON.parse(dados || '{}');
      if (typeof json === 'object' && json !== null) return json as Record<string, unknown>;
    } catch {
      // Tratado abaixo, sem repetir o conteúdo.
    }
    throw semResposta();
  }
  const comAcesso = (rota: string, acesso: string) => chamar(rota, { acesso, recusado: () => new ErroNegocio(ACESSO_VENCIDO, 409) });

  /** O nome de usuário do MQTT nem sempre vem no acesso; nesse caso, a nuvem informa. */
  async function usuarioDe(acesso: string) {
    try {
      const { username } = JSON.parse(Buffer.from(acesso.split('.')[1] ?? '', 'base64url').toString()) as { username?: unknown };
      if (typeof username === 'string' && /^u_\d{1,20}$/.test(username)) return username;
    } catch {
      // Acesso em outro formato.
    }
    const { uid } = await comAcesso('/v1/design-user-service/my/preference', acesso);
    if (!/^\d{1,20}$/.test(String(uid))) throw semResposta();
    return `u_${String(uid)}`;
  }

  return {
    async enviarCodigo(email) {
      await chamar('/v1/user-service/user/sendemail/code', {
        corpo: { email, type: 'codeLogin' },
        recusado: () => new ErroNegocio('A Bambu não aceitou este e-mail. Confira e tente de novo.', 400),
      });
    },
    async entrar(email, codigo) {
      const lido = Login.safeParse(
        await chamar('/v1/user-service/user/login', { corpo: { account: email, code: codigo }, recusado: codigoRecusado }),
      );
      if (!lido.success) throw semResposta();
      const { accessToken: acesso, expiresIn, loginType } = lido.data;
      if (!acesso) {
        if (loginType !== 'tfa') throw codigoRecusado();
        throw new ErroNegocio('Esta conta pede verificação em duas etapas, que o sistema não faz. Use a rede local.', 409);
      }
      const segundos = expiresIn && expiresIn > 0 ? Math.min(expiresIn, 3650 * DIA_S) : VALIDADE_PADRAO_S;
      const expiraEm = new Date(d.relogio.agora() + segundos * 1000).toISOString();
      return { acesso, expiraEm, usuario: await usuarioDe(acesso) };
    },
    async impressoras(acesso) {
      const { devices } = await comAcesso('/v1/iot-service/api/user/bind', acesso);
      return validos(Impressora, devices).map((i) => ({ serie: i.dev_id, nome: i.name, modelo: i.dev_product_name }));
    },
    async peso(acesso, serie, l, inicioEm) {
      const { hits } = await comAcesso('/v1/user-service/my/tasks', acesso);
      const tarefas = validos(Tarefa, hits).filter((t) => t.deviceId === serie);
      const perto = (inicio?: string | null) => Math.abs(Date.parse(inicio ?? '') - Date.parse(inicioEm)) <= FOLGA_INICIO_MS;
      const t =
        (l.subtaskId && tarefas.find((x) => x.id === l.subtaskId)) ||
        tarefas.find((x) => l.nome !== '' && x.title === l.nome && perto(x.startTime));
      if (!t) return null;
      const filamentos = (t.amsDetailMapping ?? []).map((f, indice) => ({
        indice,
        material: f.filamentType,
        corHex: corDe(f.targetColor || f.sourceColor),
        gramas: f.weight,
        posicaoAms: f.ams,
      }));
      // Sem a divisão por espaço, resta o peso total: a pessoa escolhe o rolo.
      if (!filamentos.length && t.weight) filamentos.push({ indice: 0, material: '', corHex: '', gramas: t.weight, posicaoAms: undefined });
      return { filamentos, tempoMin: t.costTime == null ? null : Math.round(t.costTime / 60) };
    },
  };
}

/** Certificado validado normalmente, pela lista do sistema. */
export const conectarNuvem = (d: Dependencias): Promise<TLSSocket> => abrirTls(d, { host: MQTT, port: 8883, servername: MQTT });

/** "a•••@g•••.com" */
export function mascarar(email: string) {
  const [conta = '', dominio = ''] = email.split('@');
  return `${conta.slice(0, 1)}•••@${dominio.slice(0, 1)}•••.${dominio.split('.').at(-1)}`;
}
