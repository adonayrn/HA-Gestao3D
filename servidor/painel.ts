// Pedidos que chegam pela barra lateral do Home Assistant (ingress), em porta própria e já com o login dele conferido.
import { type HttpBindings } from '@hono/node-server';
import type { Context } from 'hono';
import { ErroNegocio } from './banco.ts';
import type { Config } from './config.ts';

/** Único endereço que repassa os pedidos do painel. */
const SUPERVISOR = '172.30.32.2';

/**
 * Diz se o pedido entrou pela porta do painel. Nela, só o Home Assistant é atendido:
 * os cabeçalhos dele só valem porque ninguém mais consegue enviá-los.
 */
export function doPainel(c: Context, cfg: Pick<Config, 'homeAssistant'>): boolean {
  const socket = (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket;
  if (!cfg.homeAssistant || socket?.localPort !== cfg.homeAssistant.portaPainel) return false;
  if (socket.remoteAddress?.replace(/^::ffff:/i, '') !== SUPERVISOR) throw new ErroNegocio('Abra pelo painel do Home Assistant.', 403);
  return true;
}

/** O último endereço foi escrito pelo Home Assistant; os anteriores podem ser forjados. */
export const ipDoPainel = (c: Context) => c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() || SUPERVISOR;

/** A tela é do mesmo site do Home Assistant, qualquer que seja o nome usado para abri-lo. */
export function origemDoPainel(c: Context): boolean {
  const origem = c.req.header('origin') ?? '';
  const site = `http://${c.req.header('x-forwarded-host')?.split(',')[0]?.trim() ?? ''}`;
  // Sem a porta: alguns proxies não a repassam.
  return URL.canParse(origem) && URL.canParse(site) && new URL(origem).hostname === new URL(site).hostname;
}

/** Quem está no painel. O Supervisor escreve este cabeçalho e descarta o que o navegador mandar com o mesmo nome. */
export const usuarioDoPainel = (c: Context) => c.req.header('x-remote-user-id')?.trim() ?? '';
