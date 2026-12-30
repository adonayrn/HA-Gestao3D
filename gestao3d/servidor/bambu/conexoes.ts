import { z } from 'zod';
import type { ConexaoTela } from '../../compartilhado/respostas.ts';
import { auditar, type Banco, ErroNegocio, transacao } from '../banco.ts';
import { obterImpressora } from '../calculos.ts';
import type { Autor } from '../estoque.ts';
import { ipAceito } from './local.ts';
import { ACESSO_VENCIDO } from './nuvem.ts';
import { cifrar, decifrar, type TipoSegredo } from './segredos.ts';
import type { Modo } from './tipos.ts';

const serie = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z0-9]{10,20}$/, 'Informe o número de série com letras e números, como aparece na impressora.');
export const DadosConexao = z.discriminatedUnion('modo', [
  z.strictObject({ modo: z.literal('nenhuma') }),
  z.strictObject({
    modo: z.literal('local'),
    ip: z.string().trim(),
    serie,
    codigo: z.string().trim().regex(/^[\x21-\x7e]{4,32}$/, 'O código de acesso não é válido. Confira na tela da impressora.').optional(),
  }),
  z.strictObject({ modo: z.literal('nuvem'), serie }),
]);
type DadosConexao = z.infer<typeof DadosConexao>;
export const Certificado = z.object({ digital: z.string().regex(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/, 'Certificado inválido.') });
const email = z.email('Informe um e-mail válido.').max(200);
export const PedidoCodigo = z.object({ email });
export const LoginNuvem = z.object({
  email,
  codigo: z.string().trim().regex(/^[0-9A-Za-z]{4,12}$/, 'Digite o código que chegou no e-mail.'),
});

interface Linha {
  modo: Modo;
  local_ip: string;
  local_serie: string;
  local_codigo: string;
  local_digital: string;
  nuvem_acesso: string;
  nuvem_email: string;
  nuvem_usuario: string;
  nuvem_expira_em: string;
  nuvem_serie: string;
}
const VAZIA: Linha = {
  modo: 'nenhuma', local_ip: '', local_serie: '', local_codigo: '', local_digital: '',
  nuvem_acesso: '', nuvem_email: '', nuvem_usuario: '', nuvem_expira_em: '', nuvem_serie: '',
};
const lerLinha = (db: Banco, id: number) =>
  (db.prepare('SELECT * FROM conexao_impressora WHERE impressora_id = ?').get(id) as unknown as Linha | undefined) ?? VAZIA;

/** Grava só os campos informados. A auditoria diz apenas que a conexão mudou. */
function gravar(db: Banco, autor: Autor, id: number, mudar: (antes: Linha) => Partial<Linha>) {
  return transacao(db, () => {
    const { nome } = obterImpressora(db, id);
    const n = { ...lerLinha(db, id), ...mudar(lerLinha(db, id)) };
    db.prepare(
      `INSERT OR REPLACE INTO conexao_impressora (impressora_id, modo, local_ip, local_serie, local_codigo, local_digital,
         nuvem_acesso, nuvem_email, nuvem_usuario, nuvem_expira_em, nuvem_serie)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id, n.modo, n.local_ip, n.local_serie, n.local_codigo, n.local_digital,
      n.nuvem_acesso, n.nuvem_email, n.nuvem_usuario, n.nuvem_expira_em, n.nuvem_serie,
    );
    auditar(db, autor.email, 'Alterou a conexão da impressora', nome);
  });
}

const venceu = (expiraEm: string, agora: number) => !(Date.parse(expiraEm) > agora);

/** O certificado novo vem do acompanhamento, não do banco. */
type SemCertificado = Omit<ConexaoTela, 'local'> & { local: Omit<ConexaoTela['local'], 'certificadoNovo'> };

/** Para a tela do administrador. Os segredos não saem daqui. */
export function lerConexao(db: Banco, segredo: string, id: number, agora = Date.now()): SemCertificado {
  obterImpressora(db, id);
  const c = lerLinha(db, id);
  const codigoSalvo = decifrar(segredo, id, 'codigo', c.local_codigo) !== null;
  const conectada = decifrar(segredo, id, 'acesso', c.nuvem_acesso) !== null && !venceu(c.nuvem_expira_em, agora);
  return {
    modo: c.modo,
    local: { ip: c.local_ip, serie: c.local_serie, codigoSalvo, precisaCodigo: c.local_codigo !== '' && !codigoSalvo },
    nuvem: {
      email: c.nuvem_email, expiraEm: c.nuvem_expira_em, serie: c.nuvem_serie,
      conectada, precisaEntrar: c.nuvem_acesso !== '' && !conectada,
    },
  };
}

/** Dados da Bambu gravados com outro segredo, que precisam ser informados de novo. */
export function contarSegredosIlegiveis(db: Banco, segredo: string): number {
  const linhas = db.prepare('SELECT impressora_id AS id, local_codigo AS codigo, nuvem_acesso AS acesso FROM conexao_impressora').all();
  const ilegivel = (id: number, tipo: TipoSegredo, guardado: string) => guardado !== '' && decifrar(segredo, id, tipo, guardado) === null;
  return (linhas as unknown as { id: number; codigo: string; acesso: string }[])
    .flatMap((l) => [ilegivel(l.id, 'codigo', l.codigo), ilegivel(l.id, 'acesso', l.acesso)])
    .filter(Boolean).length;
}

export type AcessoImpressora =
  | { modo: 'nenhuma' }
  | { modo: 'local'; serie: string; ip: string; digital: string; codigo: string | null }
  | { modo: 'nuvem'; serie: string; usuario: string; expiraEm: string; acesso: string | null };

/** Dados decifrados, só para o acompanhamento. Segredo nulo: precisa ser informado de novo. */
export function acessoDe(db: Banco, segredo: string, id: number): AcessoImpressora {
  const c = lerLinha(db, id);
  if (c.modo === 'local') {
    return { modo: 'local', serie: c.local_serie, ip: c.local_ip, digital: c.local_digital, codigo: decifrar(segredo, id, 'codigo', c.local_codigo) };
  }
  if (c.modo === 'nuvem') {
    const acesso = decifrar(segredo, id, 'acesso', c.nuvem_acesso);
    return { modo: 'nuvem', serie: c.nuvem_serie, usuario: c.nuvem_usuario, expiraEm: c.nuvem_expira_em, acesso };
  }
  return { modo: 'nenhuma' };
}

/** Acesso da conta conectada, para listar as impressoras dela, mesmo com a leitura em outro modo. */
export function acessoNuvem(db: Banco, segredo: string, id: number, agora = Date.now()) {
  obterImpressora(db, id);
  const c = lerLinha(db, id);
  const acesso = decifrar(segredo, id, 'acesso', c.nuvem_acesso);
  if (acesso === null) throw new ErroNegocio('Conecte a conta da Bambu antes.');
  if (venceu(c.nuvem_expira_em, agora)) throw new ErroNegocio(ACESSO_VENCIDO, 409);
  return { acesso, serie: c.nuvem_serie };
}

/** No modo nuvem, confira antes se a impressora é da conta: aqui não há rede. */
export function salvarConexao(db: Banco, segredo: string, autor: Autor, id: number, d: DadosConexao, enderecosProprios: string[]) {
  return gravar(db, autor, id, (antes) => {
    if (d.modo === 'nenhuma') return { modo: 'nenhuma' };
    if (d.modo === 'nuvem') {
      acessoNuvem(db, segredo, id);
      return { modo: 'nuvem', nuvem_serie: d.serie };
    }
    if (!ipAceito(d.ip, enderecosProprios)) {
      throw new ErroNegocio('Informe um IPv4 da sua rede, como 192.168.0.10. Endereços públicos e o deste computador não são aceitos.');
    }
    const mudou = d.ip !== antes.local_ip || d.serie !== antes.local_serie;
    // Sem isso, o código guardado poderia ser enviado a outro aparelho.
    if (!d.codigo && (mudou || decifrar(segredo, id, 'codigo', antes.local_codigo) === null)) {
      throw new ErroNegocio('Digite o código de acesso: ele é pedido quando o IP ou o número de série muda.');
    }
    return {
      modo: 'local',
      local_ip: d.ip,
      local_serie: d.serie,
      ...(d.codigo && { local_codigo: cifrar(segredo, id, 'codigo', d.codigo) }),
      ...(mudou && { local_digital: '' }),
    };
  });
}

export const removerCodigo = (db: Banco, autor: Autor, id: number) =>
  gravar(db, autor, id, ({ modo }) => ({ local_codigo: '', modo: modo === 'local' ? 'nenhuma' : modo }));

/** Guarda o acesso sem mudar o modo. `email` já vem mascarado. */
export const salvarConta = (
  db: Banco,
  segredo: string,
  autor: Autor,
  id: number,
  c: { acesso: string; email: string; usuario: string; expiraEm: string },
) =>
  gravar(db, autor, id, (antes) => ({
    nuvem_acesso: cifrar(segredo, id, 'acesso', c.acesso), nuvem_email: c.email, nuvem_usuario: c.usuario, nuvem_expira_em: c.expiraEm,
    // A impressora escolhida era de outra conta.
    ...(antes.nuvem_usuario !== c.usuario && { nuvem_serie: '' }),
  }));

export const desconectarConta = (db: Banco, autor: Autor, id: number) =>
  gravar(db, autor, id, ({ modo }) => ({
    nuvem_acesso: '', nuvem_email: '', nuvem_usuario: '', nuvem_expira_em: '', nuvem_serie: '',
    modo: modo === 'nuvem' ? 'nenhuma' : modo,
  }));

export const confirmarCertificado = (db: Banco, autor: Autor, id: number, digital: string) =>
  gravar(db, autor, id, () => ({ local_digital: digital }));

/** Fixa o certificado da primeira conexão aceita, se o cadastro ainda for o mesmo. */
export const guardarDigital = (db: Banco, id: number, a: { ip: string; serie: string; digital: string }) =>
  transacao(db, () => {
    db.prepare(
      `UPDATE conexao_impressora SET local_digital = ?
       WHERE impressora_id = ? AND local_digital = '' AND local_ip = ? AND local_serie = ?`,
    ).run(a.digital, id, a.ip, a.serie);
  });
