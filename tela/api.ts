import { useCallback, useEffect, useState } from 'react';
import type { Filamento, Local, Pastas, TipoLocal } from '../compartilhado/respostas.ts';

export { AMS_MAX, GRADE_MAX, nomeFilamento, nomeVaga, numeroRolo, vagaExiste } from '../compartilhado/nomes.ts';

export * from '../compartilhado/respostas.ts';

export class ErroApi extends Error {
  status: number;
  /** Identifica o erro que a tela trata de um jeito próprio. */
  codigo?: string;
  constructor(mensagem: string, status: number, codigo?: string) {
    super(mensagem);
    this.status = status;
    this.codigo = codigo;
  }
}

async function buscar(metodo: string, rota: string, corpo?: unknown): Promise<{ status: number; dados: unknown }> {
  let resposta: Response;
  try {
    // Endereço relativo: no painel do Home Assistant, o sistema não fica na raiz do site.
    resposta = await fetch(`api${rota}`, {
      // O painel só repassa arquivos grandes em POST.
      method: corpo instanceof File ? 'POST' : metodo,
      ...(corpo instanceof File
        ? {
            headers: { 'content-type': 'application/octet-stream', 'x-nome-arquivo': encodeURIComponent(corpo.name) },
            body: corpo,
          }
        : {
            headers: { 'content-type': 'application/json' },
            body: metodo === 'GET' ? undefined : JSON.stringify(corpo ?? {}),
          }),
    });
  } catch {
    throw new ErroApi('Sem conexão com o servidor. Verifique a rede e tente de novo.', 0);
  }
  return { status: resposta.status, dados: await resposta.json().catch(() => null) };
}

export async function api<T>(metodo: string, rota: string, corpo?: unknown): Promise<T> {
  const resposta = await buscar(metodo, rota, corpo);
  const dados = resposta.dados as (T & { erro?: string; codigo?: string }) | null;
  if (resposta.status < 200 || resposta.status > 299) {
    // Sessão encerrada: o App volta para o login.
    if (resposta.status === 401 && !rota.startsWith('/auth/')) window.dispatchEvent(new Event('sessao-encerrada'));
    throw new ErroApi(dados?.erro ?? 'Não foi possível concluir. Tente de novo.', resposta.status, dados?.codigo);
  }
  return dados as T;
}

/** A sessão fica no cookie, fora do alcance da tela. */
export const entrar = (email: string, senha: string) => api('POST', '/auth/sign-in/email', { email, password: senha });

/** Conteúdo de um arquivo 3D guardado no servidor. */
export async function lerArquivo(rota: string, signal: AbortSignal): Promise<ArrayBuffer> {
  const resposta = await fetch(`api${rota}`, { signal });
  if (!resposta.ok) throw new Error('Arquivo indisponível.');
  return resposta.arrayBuffer();
}

export const mensagem = (e: unknown) => (e instanceof Error ? e.message : 'Não foi possível concluir. Tente de novo.');

export function useDados<T>(rota: string) {
  const [estado, setEstado] = useState<{ dados?: T; erro?: string }>({});
  const recarregar = useCallback(
    () =>
      api<T>('GET', rota).then(
        (dados) => setEstado({ dados }),
        (e: unknown) => setEstado((antes) => ({ ...antes, erro: mensagem(e) })),
      ),
    [rota],
  );
  useEffect(() => {
    void recarregar();
    // Desfazer pelo aviso muda o estoque fora da página aberta.
    const mudou = () => void recarregar();
    window.addEventListener('dados-mudaram', mudou);
    return () => window.removeEventListener('dados-mudaram', mudou);
  }, [recarregar]);
  return { ...estado, recarregar };
}

/** Avisa o menu que as pastas ou as quantidades mudaram. */
export const acervoMudou = () => window.dispatchEvent(new Event('acervo-mudou'));

export function usePastas() {
  const estado = useDados<Pastas>('/pastas');
  const { recarregar } = estado;
  useEffect(() => {
    const mudou = () => void recarregar();
    window.addEventListener('acervo-mudou', mudou);
    return () => window.removeEventListener('acervo-mudou', mudou);
  }, [recarregar]);
  return estado;
}

// ---------- Formatação ----------

export const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
export const kg = (g: number) =>
  `${(g / 1000).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 3 })} kg`;
/** Valor, em reais, do que resta nos rolos. */
export const valorRestante = (rolos: Filamento[]) =>
  rolos.reduce((s, f) => s + (f.precoCentavos / 100) * (f.saldoG / f.quantidadeG), 0);
export const gramasTexto = (g: number) => `${g.toLocaleString('pt-BR')} g`;
export const dia =(iso: string) => iso.split('-').reverse().join('/');
export const dataHora = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
/** "1 h 20 min". */
export const duracaoMin = (min: number) =>
  [min >= 60 && `${Math.floor(min / 60)} h`, (min % 60 > 0 || min === 0) && `${min % 60} min`].filter(Boolean).join(' ');
/** "Gaveta 3, lado esquerdo" ou só "Gaveta 3". */
export const onde = (local: string, posicao: string) => (posicao ? `${local}, ${posicao}` : local);
/** Prateleiras e gavetas de um armário. */
export const partesDe = (locais: Local[], armarioId: number) => locais.filter((l) => l.armarioId === armarioId);
/** Locais que recebem rolos: em armário com divisões, o rolo vai para uma delas. */
export const locaisDeRolo = (locais: Local[]) => locais.filter((l) => partesDe(locais, l.id).length === 0);
export const TIPOS_LOCAL: Record<TipoLocal, string> = { prateleira: 'Prateleira', gaveta: 'Gaveta', armario: 'Armário' };
