import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export type TipoSegredo = 'codigo' | 'acesso';

const VERSAO = 'v1.';
const [IV, TAG] = [12, 16];
const chaveDe = (segredo: string) => Buffer.from(hkdfSync('sha256', segredo, '', 'gestao3d/bambu/segredos/v1', 32));
/** Dado autenticado: o texto cifrado de uma impressora não serve em outra. */
const donoDe = (impressoraId: number, tipo: TipoSegredo) => Buffer.from(`impressora:${impressoraId}:${tipo}`);

export function cifrar(segredo: string, impressoraId: number, tipo: TipoSegredo, texto: string): string {
  const iv = randomBytes(IV);
  const c = createCipheriv('aes-256-gcm', chaveDe(segredo), iv, { authTagLength: TAG }).setAAD(donoDe(impressoraId, tipo));
  const dados = Buffer.concat([c.update(texto, 'utf8'), c.final()]);
  return VERSAO + Buffer.concat([iv, c.getAuthTag(), dados]).toString('base64url');
}

/** Nulo se estiver vazio, adulterado ou cifrado com outra chave. */
export function decifrar(segredo: string, impressoraId: number, tipo: TipoSegredo, guardado: string): string | null {
  if (!guardado.startsWith(VERSAO)) return null;
  try {
    const b = Buffer.from(guardado.slice(VERSAO.length), 'base64url');
    const d = createDecipheriv('aes-256-gcm', chaveDe(segredo), b.subarray(0, IV), { authTagLength: TAG })
      .setAAD(donoDe(impressoraId, tipo))
      .setAuthTag(b.subarray(IV, IV + TAG));
    return Buffer.concat([d.update(b.subarray(IV + TAG)), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}
