import { Fragment, type HTMLAttributes, type MouseEvent, useEffect, useEffectEvent, useRef, useState } from 'react';
import { calcularCusto } from '../compartilhado/calculo.ts';
import {
  api,
  type Configuracao,
  type AoVivo,
  dataHora,
  type Filamento,
  gramasTexto,
  type Impressora,
  kg,
  type Local,
  mensagem,
  type Movimentacao,
  nomeFilamento,
  nomeVaga,
  numeroRolo,
  onde,
  partesDe,
  type Pendencia,
  reais,
  type RoloMontado,
  type TipoLocal,
  useDados,
  vagaExiste,
  valorRestante,
} from './api.ts';
import { precisaConferir, somaDosUsos, useAoVivo, usosDoRolo } from './aoVivo.ts';
import { useArraste } from './arraste.tsx';
import { avisar } from './avisos.tsx';
import { CampoPosicao, FormLocal, NotaDeGrade } from './CamposLocal.tsx';
import { Carretel, SeloBaixo } from './Carretel.tsx';
import { ConsumoImpressao } from './ConsumoImpressao.tsx';
import { FormFilamento } from './FormFilamento.tsx';
import { TIPOS, trajeto } from './Historico.tsx';
import { EspacoAoVivo, EspacoDoAms, ImpressaoAoVivo, leAms } from './ImpressaoAoVivo.tsx';
import { memorizar, useMemoria, verHistorico } from './memoria.ts';
import { Menu } from './Menu.tsx';
import { MenuMover } from './MenuMover.tsx';
import { moverRolo } from './mover.ts';
import { Movimentar, type TipoMovimentar } from './Movimentar.tsx';
import { ResumoEstoque } from './ResumoEstoque.tsx';
import { Campo, Dialogo, Erro, numero, Pagina, texto } from './ui.tsx';

/** A próxima impressão. Fica só na memória da tela; os rolos da impressora ficam no banco. */
interface Montagem {
  /** Gramas digitados para cada rolo. */
  gramas: Record<number, string>;
  horas: string;
  minutos: string;
}
const VAZIA: Montagem = { gramas: {}, horas: '', minutos: '' };

/** Lugar em que o rolo tirado da impressora foi solto. */
interface Destino {
  local: Local;
  posicao: string;
}

type Janela =
  | { tipo: 'movimentar'; filamento: Filamento; acao: TipoMovimentar }
  | { tipo: 'editar'; filamento: Filamento }
  /** Sem `destino`, o local é escolhido no formulário. */
  | { tipo: 'novo'; modelo?: Filamento; destino?: { localId: number; posicao: string } }
  /** Sem `local`, cadastra um novo. */
  | { tipo: 'local'; local?: Local }
  | { tipo: 'excluir-local'; local: Local }
  | { tipo: 'posicao'; filamento: Filamento; destino: Local }
  | { tipo: 'tirar'; impressora: Impressora; rolo: RoloMontado; entra?: Filamento; destino?: Destino }
  | { tipo: 'estornar'; movimentacao: Movimentacao }
  /** A pendência é a de quando a janela abriu. */
  | { tipo: 'consumo'; pendencia: Pendencia };

/** Ações que recebem o item no rodapé. */
const ACOES: Record<string, [string, string][]> = {
  rolo: [
    ['mover', 'Mover para'],
    ['consumo', 'Registrar consumo'],
    ['ajuste', 'Ajustar saldo'],
    ['editar', 'Editar'],
    ['copiar', 'Copiar'],
    ['historico', 'Ver histórico'],
  ],
  mov: [['estornar', 'Desfazer']],
};
const DICAS: Record<string, string> = {
  rolo: 'Solte em um local, em um espaço vazio, em uma impressora ou em uma ação:',
  copia: 'Escolha o local e solte em um espaço vazio.',
  mov: 'Solte aqui para desfazer:',
};

/** Tempo que o item fica sobre um local fechado até ele abrir. */
const ABRIR_MS = 500;

/** Local visto de frente, com as portas ou a gaveta fechadas. */
const DESENHOS: Record<TipoLocal, string> = {
  armario: 'M16 3h52a3 3 0 0 1 3 3v56a3 3 0 0 1-3 3H16a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM42 3v62M36 30v9M48 30v9M21 65v5M63 65v5',
  prateleira: 'M8 24h68M8 52h68M15 12v52M69 12v52',
  gaveta: 'M12 18h60a3 3 0 0 1 3 3v30a3 3 0 0 1-3 3H12a3 3 0 0 1-3-3V21a3 3 0 0 1 3-3ZM33 36h18',
};

const nomeRolo = (f: Filamento) => `${nomeFilamento(f)} ${numeroRolo(f.id)}`;
const podeEstornar = (m: Movimentacao) => !m.estornada && m.tipo !== 'estorno' && m.tipo !== 'correcao';
/** Todas as listas abertas, inclusive o histórico, buscam os dados de novo. */
const atualizar = () => window.dispatchEvent(new Event('dados-mudaram'));

export function Bancada() {
  const { dados: listaFilamentos, erro } = useDados<Filamento[]>('/filamentos');
  const filamentos = listaFilamentos ?? [];
  const { dados: locais = [], erro: erroLocais } = useDados<Local[]>('/locais');
  const { dados: impressoras = [], erro: erroImpressoras } = useDados<Impressora[]>('/impressoras');
  const { dados: config, erro: erroConfig } = useDados<Configuracao>('/configuracao');
  const minimoG = config?.estoqueMinimoG ?? 0;
  const [historicoDe, setHistoricoDe] = useState<number>();
  const { dados: historico, erro: erroHistorico } = useDados<{ itens: Movimentacao[] }>(
    `/movimentacoes${historicoDe ? `?filamentoId=${historicoDe}` : ''}`,
  );
  const [montagens, setMontagens] = useMemoria<Record<number, Montagem>>('bancada', {});
  const montar = (impressoraId: number, m: Partial<Montagem>) =>
    setMontagens({ ...montagens, [impressoraId]: { ...(montagens[impressoraId] ?? VAZIA), ...m } });
  const [janela, setJanela] = useState<Janela>();
  const fechar = () => setJanela(undefined);
  /** Local que mostra o conteúdo. Os outros aparecem fechados. */
  const [aberto, setAberto] = useMemoria<number | undefined>('bancada-aberto', undefined);
  const conteudoAberto = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<(({ filamento: Filamento; direto?: boolean } | { local: Local } | { novo: true }) & { x: number; y: number }) | undefined>();

  const rolos = filamentos.filter((f) => f.saldoG > 0);
  const movimentacoes = (historico?.itens ?? []).slice(0, 8);
  const ocupante = (l: Local, vaga: string) => rolos.find((f) => f.localId === l.id && f.posicao === vaga);
  const rolo = (id?: string | number) => rolos.find((f) => f.id === Number(id));
  const impressora = (id: string | number) => impressoras.find((i) => i.id === Number(id));
  const impressoraDe = (f: Filamento) => impressoras.find((i) => i.rolos.some((r) => r.filamentoId === f.id));

  async function tentar(acao: () => Promise<unknown>) {
    try {
      await acao();
    } catch (e) {
      avisar(mensagem(e));
    }
    atualizar();
  }

  function aceita(item: string, alvo: string) {
    const [tipo] = item.split(':');
    const [destino, id = ''] = alvo.split(':');
    // Local fechado: abre e o item continua na mão, para escolher o espaço.
    if (destino === 'abrir') return tipo !== 'mov';
    if (tipo === 'rolo') {
      // Com AMS, a pessoa escolhe o espaço. Sem AMS, a impressora inteira recebe o rolo.
      if (destino === 'impressora') return !impressora(id)?.ams;
      return destino === 'vaga' || destino === 'local' || destino === 'espaco' || destino === 'acao';
    }
    if (tipo === 'mov') return destino === 'acao';
    return destino === 'vaga' || destino === 'local';
  }

  function soltar(item: string, alvo: string) {
    const [tipo, id] = item.split(':');
    const [destino, a = '', b = ''] = alvo.split(':');
    const local = locais.find((l) => l.id === Number(a));
    const f = rolo(id);
    if (destino === 'abrir') {
      abrir(Number(a));
      arraste.pegar(item);
    } else if (tipo === 'rolo' && f) {
      const de = impressoraDe(f);
      if (de && local) {
        const montado = de.rolos.find((r) => r.filamentoId === f.id)!;
        setJanela({ tipo: 'tirar', impressora: de, rolo: montado, destino: { local, posicao: b } });
      } else if (destino === 'vaga' && local) void tentar(() => moverRolo(f, local, b));
      else if (destino === 'local' && local) setJanela({ tipo: 'posicao', filamento: f, destino: local });
      else if (destino === 'impressora') colocar(f, Number(a), 1);
      else if (destino === 'espaco') colocar(f, Number(a), Number(b));
      else if (a === 'mover') setMenu({ filamento: f, direto: true, x: (window.innerWidth - 280) / 2, y: window.innerHeight });
      else if (a === 'consumo' || a === 'ajuste') setJanela({ tipo: 'movimentar', filamento: f, acao: a });
      else if (a === 'editar') setJanela({ tipo: 'editar', filamento: f });
      else if (a === 'copiar') arraste.pegar(`copia:${f.id}`);
      else if (a === 'historico') setHistoricoDe(f.id);
    } else if (tipo === 'copia' && local) {
      setJanela({ tipo: 'novo', modelo: f, destino: { localId: local.id, posicao: b } });
    } else if (tipo === 'mov') {
      const m = movimentacoes.find((x) => x.id === Number(id));
      if (!m) return;
      // Estornar a compra zera o rolo e não tem volta: só ela pergunta antes.
      if (m.tipo === 'compra') setJanela({ tipo: 'estornar', movimentacao: m });
      else void tentar(() => estornar(m));
    }
  }

  /** Mostra o conteúdo do local. Rola só até o começo dele aparecer, para os outros locais continuarem à vista. */
  function abrir(id?: number) {
    setAberto(id);
    if (!id) return;
    requestAnimationFrame(() => {
      if (!conteudoAberto.current) return;
      const { top, height } = conteudoAberto.current.getBoundingClientRect();
      const falta = top + Math.min(height, 260) - (window.innerHeight - 90);
      if (falta > 0) window.scrollBy(0, falta);
    });
  }

  // Local escolhido na busca do topo: mostra o conteúdo assim que ele carrega.
  const [veioDaBusca] = useMemoria('bancada-foco', false);
  const mostrarAberto = useEffectEvent(() => abrir(aberto));
  const carregou = locais.length > 0;
  useEffect(() => {
    if (!veioDaBusca || !carregou) return;
    memorizar('bancada-foco', false);
    mostrarAberto();
  }, [veioDaBusca, carregou]);

  /** Rolo escolhido na busca do topo. Fica destacado até a pessoa sair da página. */
  const [achado, setAchado] = useMemoria<number | undefined>('bancada-rolo', undefined);
  const achadoVisto = useRef(false);
  // Sem lista de dependências: espera o rolo ser desenhado, o que pode levar mais de uma atualização.
  useEffect(() => {
    if (!achado || !carregou || achadoVisto.current) return;
    const elemento = document.querySelector<HTMLElement>(`.bancada [data-item="rolo:${achado}"]`);
    if (!elemento) return;
    achadoVisto.current = true;
    memorizar('bancada-rolo', undefined);
    elemento.scrollIntoView({ block: 'center', inline: 'center' });
    elemento.focus({ preventScroll: true });
  });
  /** Abre o local do rolo e o destaca, como na busca do topo. */
  function mostrarRolo(f: Filamento) {
    achadoVisto.current = false;
    setAchado(f.id);
    if (!f.impressoraId && f.localId) abrir(f.armarioId ?? f.localId);
  }
  const comDestaque = (classe: string, f: Filamento) => (f.id === achado ? `${classe} achado` : classe);

  /** Ponto do clique ou, pelo teclado, logo abaixo do elemento. */
  function pontoDoMenu(e: MouseEvent<HTMLElement>, toque: boolean) {
    e.preventDefault();
    arraste.largar();
    avisar();
    const { left, bottom } = e.currentTarget.getBoundingClientRect();
    return e.button === 2 || toque ? { x: e.clientX, y: e.clientY } : { x: left, y: bottom };
  }
  const porToque = (e: MouseEvent<HTMLElement>) => (e.nativeEvent as PointerEvent).pointerType === 'touch';

  /** Botão direito em um local. Dentro de um armário, vale a prateleira ou gaveta clicada; sobre um rolo, vale o rolo. */
  const abreMenuLocal = (l: Local) => ({
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (e.defaultPrevented || (e.target as Element).closest('[data-item]')) return;
      setMenu({ local: l, ...pontoDoMenu(e, porToque(e)) });
    },
  });

  /** Botão direito ou tecla de menu. No toque, segurar o rolo já é arrastar. */
  const abreMenu = (f: Filamento) => ({
    onContextMenu: (e: MouseEvent<HTMLElement>) => {
      if (porToque(e)) return;
      setMenu({ filamento: f, ...pontoDoMenu(e, false) });
    },
  });

  /** Põe o rolo no espaço. Se houver outro lá, pergunta antes quanto ele gastou. */
  function colocar(f: Filamento, impressoraId: number, espaco: number) {
    const i = impressora(impressoraId);
    if (!i) return;
    const ocupante = i.rolos.find((r) => r.espaco === espaco);
    if (ocupante?.filamentoId === f.id) return;
    const jaEstaNela = i.rolos.some((r) => r.filamentoId === f.id);
    const outra = impressoraDe(f);
    if (outra && outra.id !== i.id) return avisar(`${nomeRolo(f)} está em ${outra.nome}. Tire de lá antes.`);
    if (ocupante && !jaEstaNela) return setJanela({ tipo: 'tirar', impressora: i, rolo: ocupante, entra: f });
    void tentar(() => api('POST', `/impressoras/${i.id}/rolos`, { filamentoId: f.id, espaco }));
  }

  const arraste = useArraste({
    aceita,
    aoSoltar: soltar,
    aoRecusar: (item, elemento) => {
      const outro = elemento?.closest('.vaga')?.querySelector<HTMLElement>('[data-item]')?.dataset.item;
      if (outro && outro !== item && /^(rolo|copia):/.test(item)) avisar('Já há um rolo neste espaço.');
    },
  });

  const { aoVivo, pendentes } = useAoVivo(impressoras.map((i) => i.id));
  /** Saldo menos o que a impressora já somou: a baixa no estoque é só na retirada. */
  const restante = (f: Filamento) =>
    f.impressoraId ? Math.max(0, f.saldoG - somaDosUsos(usosDoRolo(pendentes, f.impressoraId, f.id))) : f.saldoG;

  const [tipoMao = '', idMao] = arraste.mao?.split(':') ?? [];
  // Ao pegar um item, o aviso anterior sai para dar lugar às ações.
  useEffect(() => {
    if (tipoMao) avisar();
  }, [tipoMao]);

  // Parar com o item sobre um local fechado abre o local.
  const abrirSobre = useEffectEvent((id: number) => setAberto(id));
  const { sobre } = arraste;
  useEffect(() => {
    if (!sobre?.startsWith('abrir:')) return;
    const espera = setTimeout(() => abrirSobre(Number(sobre.split(':')[1])), ABRIR_MS);
    return () => clearTimeout(espera);
  }, [sobre]);

  function rotulo() {
    const f = rolo(idMao);
    if (tipoMao === 'rolo') return f ? nomeRolo(f) : '';
    if (tipoMao === 'copia') return f ? `Cópia de ${nomeFilamento(f)}` : '';
    const m = movimentacoes.find((x) => x.id === Number(idMao));
    return m ? `${TIPOS[m.tipo]}: ${nomeFilamento(m)} ${numeroRolo(m.filamentoId)}` : '';
  }

  const desenharRolo = (f: Filamento, comPosicao = false) => (
    <button
      key={f.id}
      type="button"
      {...arraste.item(`rolo:${f.id}`)}
      className={comDestaque('rolo', f)}
      {...abreMenu(f)}
    >
      <Carretel filamento={f} restaG={restante(f)} minimoG={minimoG} />
      <span>{nomeFilamento(f)}</span>
      <small>
        {numeroRolo(f.id)} · {gramasTexto(f.saldoG)}
      </small>
      {comPosicao && f.posicao && <small>{f.posicao}</small>}
      <SeloBaixo restaG={restante(f)} minimoG={minimoG} />
    </button>
  );
  /** Rolos que estão em um espaço da grade do local. */
  const encaixados = (l: Local) => rolos.filter((f) => f.localId === l.id && vagaExiste(l, f.posicao) && ocupante(l, f.posicao) === f);
  function desenharLocal(l: Local) {
    const partes = partesDe(locais, l.id);
    const guardados = rolos.filter((f) => f.localId === l.id);
    const naGrade = encaixados(l);
    const soltos = guardados.filter((f) => !naGrade.includes(f));
    const classe = l.armarioId ? `parte ${l.tipo}` : 'lugar';
    const Titulo = l.armarioId ? 'h3' : 'h2';
    const ocupados = partes.reduce((s, p) => s + encaixados(p).length, naGrade.length);
    const espacos = partes.reduce((s, p) => s + p.linhas * p.colunas, l.linhas * l.colunas);
    const conteudo = (
      <>
        <header>
          <Titulo>{l.identificacao}</Titulo>
          <span>
            {espacos ? `${ocupados} de ${espacos} ocupados` : guardados.length === 1 ? '1 rolo' : `${guardados.length} rolos`}
          </span>
          {l.armarioId ? (
            <button
              type="button"
              className="opcoes"
              data-opcoes={l.id}
              aria-haspopup="menu"
              aria-label={`Opções de ${l.caminho}`}
              onClick={(e) => setMenu({ local: l, ...pontoDoMenu(e, false) })}
            >
              Opções
            </button>
          ) : (
            <div className="botoes">
              <button type="button" onClick={() => setJanela({ tipo: 'local', local: l })} aria-label={`Editar ${l.identificacao}`}>
                Editar
              </button>
              <button
                type="button"
                onClick={() => setJanela({ tipo: 'excluir-local', local: l })}
                aria-label={`Excluir ${l.identificacao}`}
              >
                Excluir
              </button>
              <button type="button" onClick={() => abrir()} aria-label={`Fechar ${l.identificacao}`}>
                Fechar
              </button>
            </div>
          )}
        </header>
        {l.observacao && <p className="nota">{l.observacao}</p>}
        {partes.length > 0 && soltos.length > 0 && (
          <>
            <h3>Ainda sem prateleira ou gaveta</h3>
            <div className="rolos soltos">{soltos.map((f) => desenharRolo(f, true))}</div>
          </>
        )}
        {partes.length > 0 && <div className="movel">{partes.map(desenharLocal)}</div>}
        {l.linhas > 0 && (
          <div className="espacos" style={{ gridTemplateColumns: `repeat(${l.colunas}, minmax(66px, 1fr))` }}>
            {Array.from({ length: l.linhas * l.colunas }, (_, n) => {
              const linha = Math.floor(n / l.colunas) + 1;
              const coluna = (n % l.colunas) + 1;
              const vaga = nomeVaga(linha, coluna);
              const f = ocupante(l, vaga);
              return f ? (
                <div key={vaga} className="vaga cheia">
                  {desenharRolo(f)}
                </div>
              ) : (
                <div key={vaga} {...arraste.alvo(`vaga:${l.id}:${vaga}`, onde(l.caminho, vaga), 'vaga')}>
                  {tipoMao ? (
                    // Com um item na mão, o espaço inteiro é o destino.
                    <span>
                      L{linha} C{coluna}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="adicionar"
                      aria-label={`Cadastrar filamento em ${onde(l.caminho, vaga)}`}
                      onClick={() => setJanela({ tipo: 'novo', destino: { localId: l.id, posicao: vaga } })}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 5v14M5 12h14" />
                      </svg>
                      <small>
                        L{linha} C{coluna}
                      </small>
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {soltos.length > 0 && l.linhas > 0 && <h3>Sem posição</h3>}
        {partes.length === 0 && soltos.length > 0 && <div className="rolos soltos">{soltos.map((f) => desenharRolo(f, true))}</div>}
        {partes.length === 0 && <NotaDeGrade local={l} />}
      </>
    );
    // Sem espaços desenhados, o local inteiro recebe o rolo.
    return espacos ? (
      <section key={l.id} className={classe} aria-label={l.caminho} {...abreMenuLocal(l)}>
        {conteudo}
      </section>
    ) : (
      <section key={l.id} aria-label={l.caminho} {...arraste.alvo(`local:${l.id}`, l.caminho, classe)} {...abreMenuLocal(l)}>
        {conteudo}
      </section>
    );
  }
  /** Desenho do local fechado, com tudo o que há dentro dele. */
  function desenharFechado(l: Local) {
    const dentro = rolos.filter((f) => f.localId === l.id || f.armarioId === l.id);
    return (
      <button
        key={l.id}
        type="button"
        aria-expanded={aberto === l.id}
        {...arraste.alvo(`abrir:${l.id}`, undefined, 'fechado')}
        {...abreMenuLocal(l)}
        onClick={() => {
          // Com um item na mão, o clique é tratado como destino.
          if (!arraste.mao) abrir(aberto === l.id ? undefined : l.id);
        }}
      >
        <svg viewBox="0 0 84 72" aria-hidden="true">
          <path d={DESENHOS[l.tipo]} />
        </svg>
        <span>{l.identificacao}</span>
        <strong>{kg(dentro.reduce((s, f) => s + f.saldoG, 0))}</strong>
        <span className="valor">{reais(valorRestante(dentro))}</span>
        <small>{dentro.length === 1 ? '1 rolo' : `${dentro.length} rolos`}</small>
      </button>
    );
  }
  const soltosNaSala = locais.filter((l) => !l.armarioId);
  // O local de onde o rolo saiu continua na página, escondido, até o fim do arraste: sem ele, o toque se perde.
  const naMao = arraste.arrastando && (tipoMao === 'rolo' || tipoMao === 'copia') ? rolo(idMao) : undefined;
  const desenhados = soltosNaSala.filter((l) => l.id === aberto || (naMao && l.id === (naMao.armarioId ?? naMao.localId)));
  const semLocal = rolos.filter((f) => f.localId && locais.length > 0 && !locais.some((l) => l.id === f.localId));
  const roloDoHistorico = filamentos.find((f) => f.id === historicoDe);

  return (
    <Pagina titulo="Bancada">
      <p className="nota ajuda">
        Clique em um local para ver o que há dentro e no + de um espaço vazio para cadastrar um filamento. Arraste um item até o destino ou toque no item e depois no destino. No computador, o
        botão direito permite editar um rolo, movê-lo e editar ou excluir um local. No celular, segure o item por um instante antes de arrastar.
      </p>
      <Erro>{erro ?? erroLocais ?? erroImpressoras ?? erroHistorico ?? erroConfig}</Erro>
      {listaFilamentos && (
        <ResumoEstoque
          filamentos={filamentos}
          minimoG={minimoG}
          restante={restante}
          aoMostrar={mostrarRolo}
          aoAgir={(f, acao) =>
            setJanela(
              acao === 'editar'
                ? { tipo: 'editar', filamento: f }
                : acao === 'copiar'
                  ? { tipo: 'novo', modelo: f }
                  : { tipo: 'movimentar', filamento: f, acao },
            )
          }
        />
      )}
      <div className="bancada">
        <div className="locais-bancada">
          {locais.length === 0 && !erroLocais && (
            <p className="vazio">
              Cadastre um local em <strong>Novo</strong> para guardar os rolos aqui.
            </p>
          )}
          <div className="fechados">
            <button
              type="button"
              className="fechado novo"
              aria-haspopup="menu"
              aria-expanded={Boolean(menu && 'novo' in menu)}
              onClick={(e) => setMenu({ novo: true, ...pontoDoMenu(e, false) })}
            >
              <svg viewBox="0 0 84 72" aria-hidden="true">
                <path d="M42 20v32M26 36h32" />
              </svg>
              <span>Novo</span>
            </button>
            {soltosNaSala.map(desenharFechado)}
          </div>
          {desenhados.map((l) => (
            <div key={l.id} ref={l.id === aberto ? conteudoAberto : undefined} className="conteudo-aberto" hidden={l.id !== aberto}>
              {desenharLocal(l)}
            </div>
          ))}
          {semLocal.length > 0 && (
            <section className="lugar" aria-label="Local excluído">
              <header>
                <h2>Local excluído</h2>
              </header>
              <div className="rolos soltos">{semLocal.map((f) => desenharRolo(f, true))}</div>
            </section>
          )}
        </div>

        <div className="lado-bancada">
          <section className="painel" aria-label="Impressão">
            <h2>Impressão</h2>
            {impressoras.length === 0 && <p className="nota">Cadastre uma impressora no menu Impressoras para calcular o custo.</p>}
            {impressoras.map((i) => (
              <div key={i.id} {...arraste.alvo(`impressora:${i.id}`, i.nome, 'impressora')}>
                <Impressao
                  impressora={i}
                  montagem={montagens[i.id] ?? VAZIA}
                  filamentos={filamentos}
                  minimoG={minimoG}
                  alvo={(espaco) => arraste.alvo(`espaco:${i.id}:${espaco}`, `${i.nome}, espaço ${espaco}`)}
                  item={(f) => ({ ...arraste.item(`rolo:${f.id}`), className: comDestaque('pegar', f), ...abreMenu(f) })}
                  aoMudar={(m) => montar(i.id, m)}
                  aoTirar={(r) => setJanela({ tipo: 'tirar', impressora: i, rolo: r })}
                  vivo={aoVivo[i.id]}
                  pendentes={pendentes.filter((p) => p.impressoraId === i.id)}
                  aoRegistrar={(pendencia) => setJanela({ tipo: 'consumo', pendencia })}
                />
              </div>
            ))}
          </section>
          <section className="painel" aria-label="Movimentações">
            <h2>{roloDoHistorico ? `Histórico de ${nomeRolo(roloDoHistorico)}` : 'Últimas movimentações'}</h2>
            {roloDoHistorico && (
              <div className="botoes">
                <button onClick={() => setHistoricoDe(undefined)}>Ver todos os rolos</button>
                <button onClick={() => verHistorico(roloDoHistorico.id)}>Histórico completo</button>
              </div>
            )}
            {historico && movimentacoes.length === 0 && <p className="nota">Nenhuma movimentação ainda.</p>}
            <div className="movimentos">
              {movimentacoes.map((m) => {
                const conteudo = (
                  <>
                    {TIPOS[m.tipo]}: {nomeFilamento(m)} {numeroRolo(m.filamentoId)}
                    <small>
                      {[m.deltaG !== 0 && `${m.deltaG > 0 ? '+' : '−'}${gramasTexto(Math.abs(m.deltaG))}`, trajeto(m), m.detalhe]
                        .filter(Boolean)
                        .join(' · ')}
                    </small>
                    <small>{m.estornada ? 'Estornada' : dataHora(m.criadoEm)}</small>
                  </>
                );
                return podeEstornar(m) ? (
                  <button key={m.id} type="button" className="cartao" {...arraste.item(`mov:${m.id}`)}>
                    {conteudo}
                  </button>
                ) : (
                  <div key={m.id} className={`cartao fixo${m.estornada ? ' riscado' : ''}`}>
                    {conteudo}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>

      {arraste.mao && (
        <div className="rodape dock" role="region" aria-label="Item escolhido">
          <p role="status">
            <strong>{rotulo()}</strong>. {DICAS[tipoMao]}
          </p>
          <div className="zonas">
            {ACOES[tipoMao]?.map(([acao, nome]) => (
              <button key={acao} type="button" {...arraste.alvo(`acao:${acao}`)}>
                {nome}
              </button>
            ))}
            <button type="button" onClick={arraste.largar}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {arraste.fantasma(
        <>
          {tipoMao === 'rolo' && rolo(idMao) && <Carretel filamento={rolo(idMao)!} restaG={restante(rolo(idMao)!)} minimoG={minimoG} />}
          {rotulo()}
        </>,
      )}

      {menu && 'novo' in menu && (
        <Menu
          titulo="Novo"
          x={menu.x}
          y={menu.y}
          aoFechar={() => {
            setMenu(undefined);
            document.querySelector<HTMLElement>('.fechado.novo')?.focus({ preventScroll: true });
          }}
        >
          {(['novo', 'local'] as const).map((tipo) => (
            <button
              key={tipo}
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(undefined);
                setJanela({ tipo });
              }}
            >
              {tipo === 'novo' ? 'Filamento' : 'Local'}
            </button>
          ))}
        </Menu>
      )}
      {menu && 'local' in menu && (
        <Menu
          key={`local-${menu.local.id}-${menu.x}-${menu.y}`}
          titulo={menu.local.caminho}
          x={menu.x}
          y={menu.y}
          aoFechar={() => {
            setMenu(undefined);
            document.querySelector<HTMLElement>(`[data-alvo="abrir:${menu.local.id}"], [data-opcoes="${menu.local.id}"]`)?.focus({ preventScroll: true });
          }}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(undefined);
              setJanela({ tipo: 'local', local: menu.local });
            }}
          >
            Editar
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(undefined);
              setJanela({ tipo: 'excluir-local', local: menu.local });
            }}
          >
            Excluir
          </button>
        </Menu>
      )}
      {menu && 'filamento' in menu && (
        <MenuMover
          key={`${menu.filamento.id}-${menu.x}-${menu.y}`}
          {...menu}
          aoEditar={
            menu.direto
              ? undefined
              : () => {
                  setMenu(undefined);
                  setJanela({ tipo: 'editar', filamento: menu.filamento });
                }
          }
          filamentos={filamentos}
          locais={locais}
          impressoras={impressoras}
          aoFechar={() => {
            setMenu(undefined);
            document.querySelector<HTMLElement>(`[data-item="rolo:${menu.filamento.id}"]`)?.focus({ preventScroll: true });
          }}
          aoEscolher={(alvo) => {
            setMenu(undefined);
            soltar(`rolo:${menu.filamento.id}`, alvo);
          }}
        />
      )}
      {janela?.tipo === 'movimentar' && (
        <Movimentar
          filamentos={filamentos}
          inicial={{ filamento: janela.filamento, tipo: janela.acao }}
          aoFechar={fechar}
          aoSalvar={atualizar}
        />
      )}
      {janela?.tipo === 'editar' && <FormFilamento filamento={janela.filamento} todos={filamentos} aoFechar={fechar} aoSalvar={atualizar} />}
      {janela?.tipo === 'novo' && (
        <FormFilamento modelo={janela.modelo} destino={janela.destino} todos={filamentos} aoFechar={fechar} aoSalvar={atualizar} />
      )}
      {janela?.tipo === 'local' && <FormLocal local={janela.local} locais={locais} aoFechar={fechar} aoSalvar={atualizar} />}
      {janela?.tipo === 'excluir-local' && (
        <Dialogo
          titulo={`Excluir ${janela.local.caminho}?`}
          botao="Excluir"
          perigo
          aoFechar={fechar}
          aoEnviar={async () => {
            await api('DELETE', `/locais/${janela.local.id}`);
            atualizar();
          }}
        >
          {partesDe(locais, janela.local.id).length > 0 && (
            <p className="aviso">As prateleiras e gavetas deste armário também serão excluídas.</p>
          )}
          <p>O nome continua aparecendo no histórico. Um local com filamento guardado não pode ser excluído.</p>
        </Dialogo>
      )}
      {janela?.tipo === 'posicao' && (
        <Dialogo
          titulo={`Mover ${nomeRolo(janela.filamento)}`}
          botao="Mover"
          aoFechar={fechar}
          aoEnviar={async (d) => {
            await moverRolo(janela.filamento, janela.destino, texto(d, 'posicao'));
            atualizar();
          }}
        >
          <p className="trajeto">
            De <strong>{onde(janela.filamento.localNome, janela.filamento.posicao)}</strong> para{' '}
            <strong>{janela.destino.caminho}</strong>
          </p>
          <CampoPosicao valor={janela.destino.id === janela.filamento.localId ? janela.filamento.posicao : ''} />
        </Dialogo>
      )}
      {janela?.tipo === 'tirar' && (
        <TirarRolo
          {...janela}
          filamento={filamentos.find((f) => f.id === janela.rolo.filamentoId)!}
          pendentes={pendentes}
          digitado={montagens[janela.impressora.id]?.gramas[janela.rolo.filamentoId]}
          aoFechar={fechar}
          aoSalvar={(filamentoId) => {
            const { gramas } = montagens[janela.impressora.id] ?? VAZIA;
            montar(janela.impressora.id, { gramas: { ...gramas, [filamentoId]: '' } });
            atualizar();
          }}
        />
      )}
      {janela?.tipo === 'consumo' && (
        <ConsumoImpressao pendencia={janela.pendencia} filamentos={filamentos} aoFechar={fechar} aoMudar={atualizar} />
      )}
      {janela?.tipo === 'estornar' && (
        <Dialogo
          titulo="Desfazer compra?"
          botao="Desfazer compra"
          perigo
          aoFechar={fechar}
          aoEnviar={async () => {
            await estornar(janela.movimentacao);
            atualizar();
          }}
        >
          <p>
            O saldo de {nomeFilamento(janela.movimentacao)} {numeroRolo(janela.movimentacao.filamentoId)} vai a zero. O registro continua no
            histórico, e um estorno não pode ser desfeito.
          </p>
        </Dialogo>
      )}
    </Pagina>
  );
}

async function estornar(m: Movimentacao) {
  await api('POST', `/movimentacoes/${m.id}/estorno`);
  avisar('Desfeito. O estorno ficou no histórico.');
}

interface PropsTirar {
  impressora: Impressora;
  rolo: RoloMontado;
  filamento: Filamento;
  /** Rolo que fica com o espaço. */
  entra?: Filamento;
  destino?: Destino;
  pendentes: Pendencia[];
  /** Gramas já digitados para este rolo na impressão. */
  digitado?: string;
  aoFechar: () => void;
  aoSalvar: (filamentoId: number) => void;
}

interface Saida {
  ids: number[];
  dispensados: { impressaoId: number; indices: number[] }[];
  saldoG: number;
  espaco: number;
  desde: number;
  /** Onde o rolo ficou. Vazio quando esgotou. */
  lugar: string;
}

function TirarRolo({ impressora, rolo, filamento, entra, destino, pendentes, digitado, aoFechar, aoSalvar }: PropsTirar) {
  // Vale a soma de quando a janela abriu. Se outra impressão terminar, o servidor pede para conferir de novo.
  const [usos] = useState(() => usosDoRolo(pendentes, impressora.id, filamento.id));
  const acumuladoG = somaDosUsos(usos);
  const nome = nomeRolo(filamento);
  const sugestao = acumuladoG
    ? String(Math.min(acumuladoG, filamento.saldoG))
    : rolo.registradoG > 0 || filamento.saldoG === 0
      ? '0'
      : digitado;
  return (
    <Dialogo
      titulo={`${entra ? 'Trocar' : 'Tirar'} ${nome}`}
      botao={entra ? 'Trocar rolo' : 'Tirar rolo'}
      aoFechar={aoFechar}
      aoEnviar={async (d) => {
        const sai = {
          filamentoId: filamento.id,
          gramas: numero(d, 'gramas'),
          registradoG: rolo.registradoG,
          acumuladoG,
          destino: destino && { localId: destino.local.id, posicao: destino.posicao },
        };
        const rota = `/impressoras/${impressora.id}`;
        const { ids, dispensados, saldoG, espaco, desde, lugar } = entra
          ? (await api<{ saida: Saida }>('POST', `${rota}/rolos`, { filamentoId: entra.id, espaco: rolo.espaco, sai })).saida
          : await api<Saida>('POST', `${rota}/retirada`, sai);
        // Desfazer devolve o consumo e põe o rolo de volta no espaço.
        const voltar = () =>
          api('POST', `${rota}/rolos`, {
            filamentoId: filamento.id,
            espaco,
            desde,
            estornar: ids,
            dispensados,
            ...(entra && { sai: { filamentoId: entra.id, gramas: 0 } }),
          });
        avisar(
          (sai.gramas
            ? `${gramasTexto(sai.gramas)} retirados de ${nome}. Restam ${gramasTexto(saldoG)}.`
            : `${nome} saiu de ${impressora.nome} sem registrar consumo.`) + (lugar && ` O rolo está em ${lugar}.`),
          [],
          voltar,
        );
        aoSalvar(filamento.id);
      }}
    >
      <p>
        {entra && `${nomeRolo(entra)} entra no lugar. `}O rolo que sai tem {gramasTexto(filamento.saldoG)}
        {destino
          ? ` e vai para ${onde(destino.local.caminho, destino.posicao)}.`
          : ' e volta para o lugar de antes. Se outro rolo estiver lá, fica sem posição.'}
      </p>
      {rolo.registradoG > 0 && (
        <p className="aviso">
          Já registrado desde que entrou na impressora: {gramasTexto(rolo.registradoG)}. Informe só o que ainda falta.
        </p>
      )}
      {usos.length > 0 && (
        <>
          <p>A impressora somou {gramasTexto(acumuladoG)}. É a previsão do fatiador: corrija se precisar.</p>
          <ul className="usos">
            {usos.map((u) => (
              <li key={u.id}>
                {u.nome}: {gramasTexto(u.gramas)}
                {u.estimado && ' (estimativa)'}
              </li>
            ))}
          </ul>
          {acumuladoG > filamento.saldoG && <p className="aviso">A soma passa do que o rolo tem no estoque.</p>}
        </>
      )}
      <Campo rotulo="Quanto foi usado (g)" dica="Se não usou nada, informe 0. O rolo sai sem registrar consumo.">
        <input
          name="gramas"
          type="number"
          inputMode="numeric"
          min="0"
          max={filamento.saldoG}
          step="1"
          defaultValue={sugestao}
          required
          autoFocus
        />
      </Campo>
    </Dialogo>
  );
}

interface PropsImpressao {
  impressora: Impressora;
  montagem: Montagem;
  filamentos: Filamento[];
  minimoG: number;
  alvo: (espaco: number) => HTMLAttributes<HTMLDivElement>;
  item: (f: Filamento) => HTMLAttributes<HTMLButtonElement>;
  aoMudar: (m: Partial<Montagem>) => void;
  aoTirar: (r: RoloMontado) => void;
  /** Última leitura da impressora. */
  vivo?: AoVivo;
  pendentes: Pendencia[];
  aoRegistrar: (p: Pendencia) => void;
}

function Impressao({ impressora, montagem, filamentos, minimoG, alvo, item, aoMudar, aoTirar, vivo, pendentes, aoRegistrar }: PropsImpressao) {
  const [gravando, setGravando] = useState(false);
  const montados = impressora.rolos.flatMap((r) => {
    const filamento = filamentos.find((f) => f.id === r.filamentoId);
    if (!filamento) return [];
    const acumuladoG = somaDosUsos(usosDoRolo(pendentes, impressora.id, r.filamentoId));
    // Com a soma da impressora, a baixa é na retirada: nada a digitar aqui.
    const digitado = acumuladoG ? '' : (montagem.gramas[r.filamentoId] ?? '');
    return [{ ...r, filamento, acumuladoG, digitado, gramas: Number(digitado) }];
  });
  const usados = montados.filter((m) => m.gramas > 0);
  const total = usados.reduce((s, m) => s + m.gramas, 0);
  const invalido = montados.some((m) => !Number.isInteger(m.gramas) || m.gramas < 0);
  const semSaldo = usados.find((m) => m.gramas > m.filamento.saldoG);
  const horas = Number(montagem.horas) + Number(montagem.minutos) / 60;
  const precoKg = (f: Filamento) => f.precoCentavos / 100 / (f.quantidadeG / 1000);
  const custo =
    total > 0 && !invalido && horas > 0
      ? calcularCusto({
          ...impressora.valores,
          pesoG: total,
          horas,
          // Média dos preços, conforme os gramas de cada rolo.
          precoKg: usados.reduce((s, m) => s + precoKg(m.filamento) * m.gramas, 0) / total,
        })
      : undefined;

  async function registrar() {
    if (gravando) return;
    setGravando(true);
    try {
      const { ids } = await api<{ ids: number[] }>('POST', `/impressoras/${impressora.id}/consumo`, {
        rolos: usados.map((m) => ({ filamentoId: m.filamentoId, gramas: m.gramas, registradoG: m.registradoG })),
      });
      const [unico] = usados;
      avisar(
        usados.length === 1 && unico
          ? `${gramasTexto(total)} retirados de ${nomeRolo(unico.filamento)}. Restam ${gramasTexto(unico.filamento.saldoG - total)}.`
          : `${gramasTexto(total)} registrados em ${usados.length} rolos.`,
        ids,
      );
      aoMudar({ gramas: {}, horas: '', minutos: '' });
    } catch (e) {
      avisar(mensagem(e));
    }
    setGravando(false);
    atualizar();
  }

  const tempo = (nome: string, campo: 'horas' | 'minutos') => (
    <Campo rotulo={nome}>
      <input
        type="number"
        inputMode="decimal"
        min="0"
        step="any"
        value={montagem[campo]}
        onChange={(e) => aoMudar({ [campo]: e.target.value })}
      />
    </Campo>
  );
  const comAms = leAms(impressora, vivo);
  const espaco = (n: number) => {
    const m = montados.find((x) => x.espaco === n);
    const rotulo = impressora.ams ? `Espaço ${n}` : 'Rolo';
    const { className, ...destino } = alvo(n);
    if (!m) {
      return (
        <div key={n} {...destino} className={`encaixe ${className}`}>
          <span>
            {comAms ? 'Solte o rolo aqui' : rotulo}
            <EspacoAoVivo impressora={impressora} vivo={vivo} espaco={n} />
          </span>
        </div>
      );
    }
    const nome = nomeRolo(m.filamento);
    const restaG = Math.max(0, m.filamento.saldoG - m.acumuladoG);
    const descricao = (
      <span className="com-carretel">
        <Carretel filamento={m.filamento} restaG={restaG} minimoG={minimoG} />
        <span>
          {nome}
          <small>
            {impressora.ams > 0 && !comAms && `${rotulo} · `}
            {m.filamento.saldoG ? `restam ${gramasTexto(restaG)}` : 'esgotado'}
          </small>
          {m.filamento.saldoG > 0 && <SeloBaixo restaG={restaG} minimoG={minimoG} />}
        </span>
      </span>
    );
    return (
      <div key={n} {...destino} className={`encaixe cheio rolo-montado ${className}`}>
        {m.filamento.saldoG ? (
          <button type="button" {...item(m.filamento)}>
            {descricao}
          </button>
        ) : (
          <span>{descricao}</span>
        )}
        {m.acumuladoG > 0 && (
          <span className="usado">
            Usado <strong>{gramasTexto(m.acumuladoG)}</strong>
          </span>
        )}
        {m.filamento.saldoG > 0 && !m.acumuladoG && (
          <label>
            Usado
            <input
              type="number"
              inputMode="numeric"
              min="0"
              step="1"
              aria-label={`Gramas usados de ${nome}`}
              value={m.digitado}
              onChange={(e) => aoMudar({ gramas: { ...montagem.gramas, [m.filamentoId]: e.target.value } })}
            />
            g
          </label>
        )}
        <button type="button" onClick={() => aoTirar(m)} aria-label={`Tirar ${nome} de ${impressora.nome}`}>
          Tirar
        </button>
        <EspacoAoVivo impressora={impressora} vivo={vivo} espaco={n} filamento={m.filamento} />
      </div>
    );
  };

  return (
    <>
      <h3>{impressora.nome}</h3>
      <ImpressaoAoVivo impressora={impressora} vivo={vivo} pendentes={pendentes.filter((p) => precisaConferir(p, impressora))} total={pendentes.length} aoRegistrar={aoRegistrar} />
      {impressora.ams > 0 && (
        <p className="nota">
          AMS: {montados.length} de {impressora.ams} espaços com rolo
        </p>
      )}
      {comAms ? (
        <div className="com-ams">
          <p className="nota">Seu rolo</p>
          <p className="nota">No AMS</p>
          {Array.from({ length: impressora.ams }, (_, n) => (
            <Fragment key={n}>
              {espaco(n + 1)}
              <EspacoDoAms impressora={impressora} vivo={vivo} espaco={n + 1} />
            </Fragment>
          ))}
        </div>
      ) : (
        Array.from({ length: impressora.ams || 1 }, (_, n) => espaco(n + 1))
      )}
      {!montados.length ? (
        <p className="nota">{comAms ? 'Solte cada rolo ao lado do espaço equivalente do AMS.' : 'Solte aqui um rolo.'}</p>
      ) : total === 0 && !invalido ? (
        <p className="nota">
          {montados.some((m) => m.acumuladoG)
            ? 'A impressora soma os gramas de cada impressão. O estoque muda quando você tira o rolo.'
            : 'Informe os gramas usados para registrar o consumo e ver o custo.'}
        </p>
      ) : (
        <>
          <div className="par">
            {tempo('Horas', 'horas')}
            {tempo('Minutos', 'minutos')}
          </div>
          {custo ? (
            <dl className="parcelas">
              <div>
                <dt>Custo</dt>
                <dd>{reais(custo.total)}</dd>
              </div>
              <div>
                <dt>Venda sugerida</dt>
                <dd>{reais(custo.venda)}</dd>
              </div>
            </dl>
          ) : (
            <p className="nota">Informe o tempo para ver o custo.</p>
          )}
          {invalido ? (
            <p className="aviso">Informe os gramas em números inteiros.</p>
          ) : semSaldo ? (
            <p className="aviso">
              {nomeRolo(semSaldo.filamento)} tem só {gramasTexto(semSaldo.filamento.saldoG)}.
            </p>
          ) : (
            total > 0 && (
              <button type="button" className="principal largo" onClick={() => void registrar()}>
                {gravando
                  ? 'Registrando…'
                  : `Registrar consumo de ${gramasTexto(total)}${usados.length > 1 ? ` em ${usados.length} rolos` : ''}`}
              </button>
            )
          )}
        </>
      )}
    </>
  );
}
