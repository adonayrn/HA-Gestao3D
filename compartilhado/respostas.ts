/** Formato das respostas da API, usado no servidor e nas telas. */

export type TipoLocal = 'prateleira' | 'gaveta' | 'armario';

export interface Usuario {
  nome: string;
  email: string;
  papel: 'admin' | 'usuario';
  /** Os acessos vêm do Home Assistant. */
  homeAssistant?: boolean;
  /** Aberto pela barra lateral do Home Assistant: não há sessão para encerrar. */
  painel?: boolean;
}
export interface Local {
  id: number;
  tipo: TipoLocal;
  identificacao: string;
  observacao: string;
  linhas: number;
  colunas: number;
  /** Armário em que a prateleira ou a gaveta está. Nulo: local solto. */
  armarioId: number | null;
  /** Nome completo: "Armário 1, Prateleira 2". */
  caminho: string;
}
export interface Filamento {
  id: number;
  material: string;
  variacao: string;
  cor: string;
  corHex: string;
  cor2: string;
  cor2Hex: string;
  marca: string;
  loja: string;
  precoCentavos: number;
  dataCompra: string;
  quantidadeG: number;
  saldoG: number;
  /** Impressora em que o rolo está. Nela, ele não ocupa nenhum local. */
  impressoraId: number | null;
  localId: number | null;
  localTipo: TipoLocal | null;
  /** Nome completo do local, "Armário 1, Prateleira 2", ou nome da impressora. */
  localNome: string;
  armarioId: number | null;
  armarioNome: string | null;
  posicao: string;
  embalagem: '' | 'caixa' | 'saco';
}
export interface Movimentacao {
  id: number;
  filamentoId: number;
  material: string;
  variacao: string;
  cor: string;
  cor2: string;
  tipo: 'compra' | 'consumo' | 'transferencia' | 'ajuste' | 'correcao' | 'estorno';
  deltaG: number;
  origem: string | null;
  origemPosicao: string;
  destino: string | null;
  destinoPosicao: string;
  detalhe: string;
  estornoDe: number | null;
  usuario: string;
  criadoEm: string;
  estornada: 0 | 1;
}
/** Resposta de uma movimentação gravada. */
export interface Lancado {
  id: number;
  saldoG: number;
}
/** `stl` nos campos é de quando só esse formato era aceito: vale para qualquer arquivo 3D. */
export interface Peca {
  id: number;
  nome: string;
  pesoG: number | null;
  /** Nula: sem pasta. */
  pastaId: number | null;
  stlArquivo: string | null;
  stlBytes: number | null;
  /** Versão da imagem do arquivo. Nula enquanto ela não foi criada. */
  miniatura: string | null;
}
export interface Pastas {
  pastas: { id: number; nome: string; total: number }[];
  /** Peças fora de pasta. */
  semPasta: number;
}
export interface Configuracao {
  estoqueMinimoG: number;
}
/** Valores padrão guardados em cada impressora. */
export const CAMPOS_IMPRESSORA = [
  ['potenciaW', 'Potência média (W)'],
  ['tarifaKwh', 'Energia (R$ por kWh)'],
  ['desgasteHora', 'Desgaste (R$ por hora)'],
  ['maoDeObra', 'Mão de obra (R$)'],
  ['perdasPct', 'Perdas e falhas (%)'],
  ['lucroPct', 'Lucro sobre o custo (%)'],
] as const;
export type ValoresImpressora = Record<(typeof CAMPOS_IMPRESSORA)[number][0], number>;
export interface Impressora {
  id: number;
  nome: string;
  modelo: string;
  valores: ValoresImpressora;
  /** Filamentos que o AMS comporta. Zero: sem AMS, um rolo por vez. */
  ams: number;
  rolos: RoloMontado[];
}
export interface RoloMontado {
  filamentoId: number;
  espaco: number;
  /** Consumo já registrado desde que o rolo entrou na impressora. */
  registradoG: number;
}
export interface Calculo {
  id: number;
  nome: string;
  impressoraId: number | null;
  impressora: string;
  /** Nomes dos filamentos, juntos. */
  filamento: string;
  filamentos: { filamentoId: number; nome: string; gramas: number; precoKg: number }[];
  valores: ValoresImpressora & { precoKg: number; pesoG: number; horas: number };
  custoCentavos: number;
  vendaCentavos: number;
  usuario: string;
  criadoEm: string;
  podeExcluir: boolean;
}

// ---------- Impressora Bambu Lab ----------

/** Como a impressora é lida. */
export type ModoConexao = 'nenhuma' | 'local' | 'nuvem';
export interface EspacoAms {
  espaco: number;
  /** Vazio: espaço sem filamento ou não informado. */
  material: string;
  corHex: string;
}
export interface EstadoImpressora {
  situacao: 'preparando' | 'imprimindo' | 'pausada' | 'concluida' | 'interrompida' | 'parada' | 'desconhecida';
  nome: string;
  progresso: number | null;
  camada: number | null;
  camadas: number | null;
  restanteMin: number | null;
  emUso: number | 'externo' | null;
  ams: EspacoAms[];
}
export interface AoVivo {
  conexao: 'desligada' | 'conectando' | 'conectada' | 'sem_conexao' | 'recusada' | 'certificado' | 'dados' | 'vencida';
  via: 'local' | 'nuvem' | null;
  aviso: string | null;
  lidoEm: string | null;
  estado: EstadoImpressora | null;
  impressao: { filamentos: { espaco: number | null; gramas: number }[]; totalG: number } | null;
  /** Só vem a partir de 7 dias antes. */
  nuvemVence: string | null;
}
/** Impressão que terminou e espera uma pessoa confirmar o consumo. */
export interface Pendencia {
  id: number;
  impressoraId: number;
  impressora: string;
  nome: string;
  inicioEm: string;
  fimEm: string;
  resultado: 'concluida' | 'interrompida' | 'incerto';
  progresso: number;
  /** Maior que zero: o acompanhamento começou no meio da impressão. */
  progressoInicial: number;
  tempoMin: number | null;
  lendoPeso: boolean;
  /** Já teve consumo gravado e desfeito. */
  reaberta: boolean;
  filamentos: {
    indice: number;
    material: string;
    corHex: string;
    previstoG: number;
    sugeridoG: number;
    espaco: number | null;
    externo: boolean;
    achadoPelaCor: boolean;
    filamentoId: number | null;
  }[];
  /** Consumo de cada rolo desde o início da impressão. Ausente: zero. */
  registrados: { filamentoId: number; gramas: number }[];
  /** Consumo desta impressão que continua valendo. */
  gravados: { filamentoId: number; gramas: number }[];
}
/** Dados da conexão que só o administrador vê. O código de acesso nunca vem. */
export interface ConexaoTela {
  modo: ModoConexao;
  local: { ip: string; serie: string; codigoSalvo: boolean; precisaCodigo: boolean; certificadoNovo: string | null };
  nuvem: { email: string; expiraEm: string; serie: string; conectada: boolean; precisaEntrar: boolean };
}
export type DadosConexao =
  | { modo: 'nenhuma' }
  | { modo: 'local'; ip: string; serie: string; codigo?: string }
  | { modo: 'nuvem'; serie: string };
export interface ImpressoraNuvem {
  serie: string;
  nome: string;
  modelo: string;
}
export interface ItemTeste {
  ok: boolean;
  texto: string;
}
export interface ResultadoTeste {
  estado: ItemTeste;
  ams: ItemTeste;
  peso: ItemTeste;
  certificadoNovo: string | null;
}

// ---------- Histórico e administração ----------

export interface PaginaHistorico {
  itens: Movimentacao[];
  temMais: boolean;
  consumoG: number;
}
export interface Acesso {
  id: number;
  /** No Home Assistant, o nome de usuário; vazio se a pessoa não tiver um. */
  email: string;
  papel: 'admin' | 'usuario';
  nome: string | null;
}
export interface RegistroAuditoria {
  id: number;
  email: string;
  acao: string;
  detalhe: string;
  criadoEm: string;
}
export interface LinkSenha {
  url: string;
  expiraEm: string;
}
export interface Copia {
  config: { destino: 'local' | 'onedrive' | 'google'; pasta: string; frequencia: 'dia' | 'semana' | 'manual'; manter: number } | null;
  estado: { ultimaEm?: string; arquivo?: string; bytes?: number; erro?: string };
  /** Pastas encontradas no computador do servidor. Nulas: o programa não está instalado. */
  onedrive: string | null;
  google: string | null;
  /** Só no Home Assistant: a única pasta aceita. */
  homeAssistant?: { pasta: string };
}

// ---------- Acesso ----------

export interface Saude {
  ok: true;
}
export interface OpcoesLogin {
  google: boolean;
  /** Entra com o usuário e a senha do Home Assistant. */
  homeAssistant: boolean;
  painel: boolean;
}
