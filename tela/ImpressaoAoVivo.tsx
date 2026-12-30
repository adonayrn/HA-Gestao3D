import { distanciaCor, mesmoMaterial } from '../compartilhado/cor.ts';
import { PENDENCIAS_MAX } from '../compartilhado/nomes.ts';
import { type AoVivo, dataHora, duracaoMin, type EstadoImpressora, type Filamento, gramasTexto, type Impressora, type Pendencia } from './api.ts';
import { tomDaCor } from './CamposCorMarca.tsx';

const SITUACOES: Record<EstadoImpressora['situacao'], string> = {
  preparando: 'Preparando',
  imprimindo: 'Imprimindo',
  pausada: 'Pausada',
  concluida: 'Concluída',
  interrompida: 'Cancelada ou com falha',
  parada: 'Parada',
  desconhecida: 'Situação não reconhecida',
};
/** Reserva: o texto costuma vir pronto do servidor. */
const AVISOS: Partial<Record<AoVivo['conexao'], string>> = {
  sem_conexao: 'Sem conexão.',
  recusada: 'Acesso recusado. Um administrador precisa conferir a conexão.',
  certificado: 'O certificado mudou. Um administrador precisa confirmar.',
  dados: 'A conexão precisa ser configurada de novo.',
  vencida: 'O acesso à nuvem venceu. Um administrador precisa conectar a conta de novo.',
};
/** Acima disso, a cor do rolo é outra. A escala vai até 441. */
const COR_DIFERENTE = 120;

const emAndamento = (e: EstadoImpressora) => e.situacao === 'preparando' || e.situacao === 'imprimindo' || e.situacao === 'pausada';

/** "às 14:32" ou, se não foi hoje, "em 21/12/2026, 14:32". */
function quando(iso: string) {
  const data = new Date(iso);
  return data.toDateString() === new Date().toDateString()
    ? `às ${data.toLocaleTimeString('pt-BR', { timeStyle: 'short' })}`
    : `em ${dataHora(iso)}`;
}

interface Props {
  impressora: Impressora;
  vivo?: AoVivo;
  /** Consumos que a soma dos rolos não resolve. */
  pendentes: Pendencia[];
  /** Impressões sem baixa, com as somadas nos rolos. */
  total: number;
  aoRegistrar: (p: Pendencia) => void;
}

/** O que a impressora está fazendo, os avisos dela e os consumos que esperam confirmação. */
export function ImpressaoAoVivo({ impressora, vivo, pendentes, total, aoRegistrar }: Props) {
  const estado = vivo?.conexao === 'desligada' ? null : vivo?.estado;
  const avisos: string[] = [];
  if (vivo) {
    const texto = vivo.aviso ?? AVISOS[vivo.conexao];
    const leitura = vivo.lidoEm ? `Última leitura: ${dataHora(vivo.lidoEm)}.` : 'Ainda sem leitura.';
    if (texto) avisos.push(vivo.conexao === 'sem_conexao' ? `${texto} ${leitura}` : texto);
    if (vivo.nuvemVence) {
      avisos.push(
        `O acesso à nuvem vence em ${new Date(vivo.nuvemVence).toLocaleDateString('pt-BR')}. Um administrador precisa conectar a conta de novo.`,
      );
    }
    if (estado && estado.ams.length > 0 && estado.ams.length !== impressora.ams) {
      const lidos = estado.ams.length === 1 ? '1 espaço' : `${estado.ams.length} espaços`;
      avisos.push(`O AMS informa ${lidos}, e o cadastro ${impressora.ams ? `tem ${impressora.ams}` : 'está sem AMS'}.`);
    }
  }
  if (total >= PENDENCIAS_MAX) {
    avisos.push(`Há ${total} impressões sem baixa no estoque. Tire os rolos ou registre os consumos para as próximas impressões serem acompanhadas.`);
  }
  if ((!vivo || vivo.conexao === 'desligada') && avisos.length === 0 && pendentes.length === 0) return null;

  // Uma por vez: ao resolver a mais antiga, aparece a próxima.
  const [primeira] = pendentes;
  const semRolo = primeira?.filamentos.some((f) => f.filamentoId === null && f.espaco !== null);
  const mostraImpressao = estado && estado.situacao !== 'parada';
  const andando = estado && emAndamento(estado);
  const detalhes = mostraImpressao
    ? [
        estado.camada !== null && `Camada ${estado.camada}${estado.camadas ? ` de ${estado.camadas}` : ''}`,
        andando && estado.restanteMin !== null && `resta ${duracaoMin(estado.restanteMin)}`,
        vivo?.impressao && vivo.impressao.totalG > 0 && `${gramasTexto(vivo.impressao.totalG)} previstos`,
      ].filter(Boolean)
    : [];

  return (
    <div className="ao-vivo">
      {estado && (
        <p>
          <strong className={estado.situacao === 'interrompida' ? 'aviso' : undefined}>{SITUACOES[estado.situacao]}</strong>
          {mostraImpressao && estado.nome && `: ${estado.nome}`}
        </p>
      )}
      {mostraImpressao && estado.progresso !== null && (
        <div className="progresso">
          <progress max={100} value={estado.progresso} aria-label={`Progresso em ${impressora.nome}`} />
          <span>{estado.progresso} %</span>
        </div>
      )}
      {detalhes.length > 0 && <p className="nota">{detalhes.join(' · ')}</p>}
      {andando && estado.emUso === 'externo' && impressora.ams > 0 && <p className="nota">Em uso: carretel fora do AMS.</p>}
      {vivo?.conexao === 'conectando' && !estado && <p className="nota">Conectando à impressora…</p>}
      {estado && vivo?.lidoEm && vivo.conexao !== 'sem_conexao' && <p className="nota">Lido {quando(vivo.lidoEm)}</p>}
      <div role="status">
        {avisos.map((a) => (
          <p key={a} className="aviso">
            {a}
          </p>
        ))}
        {primeira && (
          <p className="aviso">
            Consumo pendente: {primeira.nome}
            {primeira.resultado === 'interrompida' && ' (cancelada ou com falha)'}
            {pendentes.length > 1 && ` e mais ${pendentes.length - 1}`}
            {primeira.lendoPeso ? '. Buscando os gramas…' : semRolo && '. Solte o rolo no espaço dele para somar, ou registre.'}
          </p>
        )}
      </div>
      {primeira && (
        <button type="button" className="largo" aria-label={`Registrar consumo de ${primeira.nome}`} onClick={() => aoRegistrar(primeira)}>
          Registrar consumo{pendentes.length > 1 && `: ${primeira.nome}`}
        </button>
      )}
    </div>
  );
}

/** O rolo montado não parece ser o que o AMS informa. Sem cor ou material, não há o que comparar. */
function diferente(f: Filamento, material: string, corHex: string) {
  if (!material) return false;
  if (!mesmoMaterial(f.material, material)) return true;
  const tons = [tomDaCor(f.cor, f.corHex), f.cor2 && tomDaCor(f.cor2, f.cor2Hex)].filter(Boolean) as string[];
  const distancias = tons.map((t) => distanciaCor(t, corHex)).filter((d) => d !== null);
  // No rolo de duas cores, basta uma delas ser parecida.
  return distancias.length > 0 && Math.min(...distancias) > COR_DIFERENTE;
}

interface PropsEspaco {
  impressora: Impressora;
  vivo?: AoVivo;
  espaco: number;
  /** Rolo que está no espaço, pelo cadastro. */
  filamento?: Filamento;
}

/** Última leitura em uso. Desligada, a leitura antiga não vale. */
const estadoDe = (vivo?: AoVivo) => (vivo && vivo.conexao !== 'desligada' ? vivo.estado : null);

/** A impressora informou os espaços do AMS: o quadro mostra a coluna fixa ao lado dos rolos. */
export const leAms = (impressora: Impressora, vivo?: AoVivo) => impressora.ams > 0 && (estadoDe(vivo)?.ams.length ?? 0) > 0;

const usaEspaco = (impressora: Impressora, estado: EstadoImpressora, espaco: number) =>
  emAndamento(estado) && estado.emUso === (impressora.ams > 0 ? espaco : 'externo');

/** No espaço do rolo: gramas previstos e o aviso de que ele não parece ser o do AMS. */
export function EspacoAoVivo({ impressora, vivo, espaco, filamento }: PropsEspaco) {
  const estado = estadoDe(vivo);
  if (!vivo || !estado) return null;
  const temAms = impressora.ams > 0;
  const lido = temAms ? estado.ams.find((e) => e.espaco === espaco) : undefined;
  const previstos = vivo.impressao?.filamentos ?? [];
  const previsto = (temAms ? previstos.filter((p) => p.espaco === espaco) : previstos.length === 1 ? previstos : []).reduce(
    (s, p) => s + p.gramas,
    0,
  );
  // Com a coluna do AMS, "em uso" aparece nela.
  const emUso = !leAms(impressora, vivo) && usaEspaco(impressora, estado, espaco);
  const outro = lido && filamento && diferente(filamento, lido.material, lido.corHex);
  if (!previsto && !emUso && !outro) return null;
  return (
    <small className="do-ams">
      {previsto > 0 && <span>previsto {gramasTexto(previsto)}</span>}
      {emUso && <strong>em uso</strong>}
      {outro && <span className="aviso">Diferente do AMS: confira o rolo.</span>}
    </small>
  );
}

/** Coluna fixa: o que a impressora informa do espaço. Não recebe rolo. */
export function EspacoDoAms({ impressora, vivo, espaco }: Omit<PropsEspaco, 'filamento'>) {
  const estado = estadoDe(vivo);
  if (!estado) return null;
  const lido = estado.ams.find((e) => e.espaco === espaco);
  return (
    <div className="lido-ams">
      Espaço {espaco}
      <small>
        {!lido ? 'sem leitura' : lido.material || 'sem filamento informado'}
        {lido?.material && lido.corHex && (
          <>
            {' '}
            <span className="amostra" style={{ background: lido.corHex }} aria-hidden="true" />
            {lido.corHex}
          </>
        )}
      </small>
      {usaEspaco(impressora, estado, espaco) && <strong>em uso</strong>}
    </div>
  );
}
