/** Nuvem simulada: um `fetch` falso, com contador por rota. Nada sai deste processo. */

export const ACESSO = 'cabecalho.eyJ1c2VybmFtZSI6InVfMTIzNDU2In0.assinatura-secreta';
export const EMAIL = 'fulano.silva@correio.test';
/** Vem na lista de impressoras da Bambu e nunca pode aparecer. */
export const CODIGO_DA_NUVEM = 'dev-code-55512';

const API = 'https://api.bambulab.com';
export const ROTAS = {
  codigo: '/v1/user-service/user/sendemail/code',
  login: '/v1/user-service/user/login',
  preferencia: '/v1/design-user-service/my/preference',
  impressoras: '/v1/iot-service/api/user/bind',
  tarefas: '/v1/user-service/my/tasks',
} as const;
type Rota = keyof typeof ROTAS;

export const json = (corpo: unknown, status = 200) =>
  new Response(JSON.stringify(corpo), { status, headers: { 'content-type': 'application/json' } });
export const pagina = (status = 200) =>
  new Response('<html>Confirme que você é humano</html>', { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

export class NuvemFalsa {
  chamadas: Record<Rota, number> = { codigo: 0, login: 0, preferencia: 0, impressoras: 0, tarefas: 0 };
  pedidos: { rota: Rota; metodo: string; corpo: unknown; autorizacao: string | null }[] = [];
  /** Endereços visitados por seguir um redirecionamento. */
  desvios: string[] = [];
  aparelhos: object[] = [
    { dev_id: '01A00TESTE0001', name: 'A1 da sala', dev_product_name: 'A1', dev_access_code: CODIGO_DA_NUVEM },
  ];
  tarefas: object[] = [];
  /** Substitui a resposta de uma rota. */
  respostas: Partial<Record<Rota, () => Response | Promise<Response>>> = {};

  buscar: typeof fetch = async (entrada, opcoes = {}) => {
    const url = String(entrada);
    const rota = (Object.keys(ROTAS) as Rota[]).find((r) => url === API + ROTAS[r]);
    if (!rota) throw new Error('Endereço que a nuvem simulada não conhece.');
    this.chamadas[rota]++;
    this.pedidos.push({
      rota,
      metodo: opcoes.method ?? 'GET',
      corpo: opcoes.body ? JSON.parse(String(opcoes.body)) : null,
      autorizacao: new Headers(opcoes.headers).get('authorization'),
    });
    const r = await (this.respostas[rota]?.() ?? this.#padrao(rota));
    if (r.status >= 300 && r.status < 400) {
      // Igual ao fetch real: com "error", falha; com "manual", devolve; senão, segue.
      if (opcoes.redirect === 'error') throw new TypeError('fetch failed');
      if (opcoes.redirect !== 'manual') this.desvios.push(r.headers.get('location') ?? '');
    }
    return r;
  };
  #padrao(rota: Rota) {
    if (rota === 'codigo') return new Response('');
    if (rota === 'login') return json({ accessToken: ACESSO, expiresIn: 90 * 86_400, loginType: '' });
    if (rota === 'preferencia') return json({ uid: 987654 });
    if (rota === 'impressoras') return json({ message: 'success', devices: this.aparelhos });
    return json({ total: this.tarefas.length, hits: this.tarefas });
  }
}
