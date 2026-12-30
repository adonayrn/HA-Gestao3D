import { type KeyboardEvent, useState } from 'react';
import { api, type ConexaoTela, type DadosConexao, type ImpressoraNuvem, mensagem, type ModoConexao, type ResultadoTeste, useDados } from './api.ts';
import { Campo, Erro } from './ui.tsx';

interface Valores {
  modo: ModoConexao;
  ip: string;
  serie: string;
  /** Só o que foi digitado agora: o código salvo não volta para a tela. */
  codigo: string;
  serieNuvem: string;
}
export type Conexao = ReturnType<typeof useConexao>;

/** Conexão salva e o que foi mudado nela. Fica fora do formulário para o "Salvar" da janela também gravar. */
export function useConexao(impressoraId: number) {
  const rota = `/admin/impressoras/${impressoraId}/conexao`;
  const { dados: salva, erro, recarregar } = useDados<ConexaoTela>(rota);
  /** Só o que difere do salvo. */
  const [rascunho, setRascunho] = useState<Partial<Valores>>({});
  const valores: Valores = {
    modo: salva?.modo ?? 'nenhuma',
    ip: salva?.local.ip ?? '',
    serie: salva?.local.serie ?? '',
    codigo: '',
    serieNuvem: salva?.nuvem.serie ?? '',
    ...rascunho,
  };
  const { modo } = valores;
  const [ip, serie, codigo] = [valores.ip.trim(), valores.serie.trim(), valores.codigo.trim()];
  const outroAparelho = Boolean(salva) && (ip !== salva?.local.ip || serie !== salva.local.serie);
  /** O código não é reaproveitado em outro aparelho. */
  const pedeCodigo = !salva?.local.codigoSalvo || salva.local.precisaCodigo || outroAparelho;
  const alterado =
    salva !== undefined &&
    (modo !== salva.modo ||
      (modo === 'local' && (outroAparelho || codigo !== '')) ||
      (modo === 'nuvem' && valores.serieNuvem !== salva.nuvem.serie));

  /** O que impede salvar ou testar. */
  let falta = '';
  if (modo === 'local') {
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) falta = 'Informe o IP da impressora, como 192.168.0.10.';
    else if (!/^[A-Z0-9]{10,20}$/.test(serie)) falta = 'Informe o número de série da impressora: de 10 a 20 letras e números.';
    else if (pedeCodigo && !codigo) falta = 'Digite o código de acesso da impressora.';
  } else if (modo === 'nuvem') {
    if (!salva?.nuvem.conectada || salva.nuvem.precisaEntrar) falta = 'Conecte a conta da Bambu antes.';
    else if (!valores.serieNuvem) falta = 'Escolha qual impressora da conta é esta.';
  }

  return {
    rota,
    salva,
    erro,
    recarregar,
    valores,
    pedeCodigo,
    alterado,
    /** Conexão que não mudou não impede salvar o resto da impressora. */
    falta: alterado ? falta : '',
    faltaParaTestar: falta,
    mudar: (m: Partial<Valores>) => setRascunho({ ...rascunho, ...m }),
    async salvar() {
      if (!alterado) return;
      if (falta) throw new Error(falta);
      const dados: DadosConexao =
        modo === 'local'
          ? { modo, ip, serie, codigo: codigo || undefined }
          : modo === 'nuvem'
            ? { modo, serie: valores.serieNuvem }
            : { modo };
      await api('PUT', rota, dados);
      await recarregar();
      setRascunho({});
    },
  };
}

const OPCOES: [ModoConexao, string, string][] = [
  ['nenhuma', 'Sem conexão', 'O consumo é registrado à mão.'],
  ['local', 'Rede local', 'Direto com a impressora, na mesma rede deste servidor.'],
  ['nuvem', 'Nuvem da Bambu', 'Pela conta da Bambu, com um código enviado ao e-mail.'],
];
const DIA_MS = 24 * 60 * 60 * 1000;
const TESTES = [
  ['estado', 'Estado'],
  ['ams', 'AMS'],
  ['peso', 'Peso'],
] as const;

type Acao = 'testar' | 'confirmar' | 'codigo' | 'entrar' | 'lista' | 'remover';

/** Como a impressora é lida. Os campos ficam dentro do formulário da impressora, mas são gravados à parte. */
export function ConexaoImpressora({ conexao }: { conexao: Conexao }) {
  const { rota, salva, valores, mudar, recarregar } = conexao;
  const [agora] = useState(() => Date.now());
  const [ocupado, setOcupado] = useState<Acao>();
  const [erro, setErro] = useState('');
  const [resultado, setResultado] = useState<ResultadoTeste>();
  /** Etapa do login na nuvem. */
  const [etapa, setEtapa] = useState<'email' | 'codigo'>();
  const [email, setEmail] = useState('');
  const [codigoEmail, setCodigoEmail] = useState('');
  const [daConta, setDaConta] = useState<ImpressoraNuvem[]>();
  /** Remoção que espera a confirmação. */
  const [removendo, setRemovendo] = useState<'codigo' | 'nuvem'>();

  async function fazer(acao: Acao, tarefa: () => Promise<unknown>) {
    if (ocupado) return;
    setErro('');
    setOcupado(acao);
    try {
      await tarefa();
    } catch (e) {
      setErro(mensagem(e));
    }
    setOcupado(undefined);
  }
  function editar(m: Partial<Valores>) {
    setErro('');
    setResultado(undefined);
    mudar(m);
  }

  const testar = () =>
    fazer('testar', async () => {
      setResultado(undefined);
      if (conexao.faltaParaTestar) throw new Error(conexao.faltaParaTestar);
      await conexao.salvar();
      setResultado(await api<ResultadoTeste>('POST', `${rota}/teste`));
      await recarregar();
    });
  const enviarCodigo = () =>
    fazer('codigo', async () => {
      if (!/^\S+@\S+\.\S+$/.test(email.trim())) throw new Error('Informe o e-mail da conta da Bambu.');
      await api('POST', `${rota}/nuvem/codigo`, { email: email.trim() });
      setCodigoEmail('');
      setEtapa('codigo');
    });
  const entrar = () =>
    fazer('entrar', async () => {
      if (!codigoEmail.trim()) throw new Error('Digite o código que chegou no e-mail.');
      const { impressoras } = await api<{ impressoras: ImpressoraNuvem[] }>('POST', `${rota}/nuvem/login`, {
        email: email.trim(),
        codigo: codigoEmail.trim(),
      });
      setDaConta(impressoras);
      setEtapa(undefined);
      setEmail('');
      setCodigoEmail('');
      await recarregar();
    });
  const listar = () => fazer('lista', async () => setDaConta(await api<ImpressoraNuvem[]>('GET', `${rota}/nuvem/impressoras`)));
  const remover = (o: 'codigo' | 'nuvem') =>
    fazer('remover', async () => {
      await api('DELETE', `${rota}/${o}`);
      setRemovendo(undefined);
      setResultado(undefined);
      if (o === 'nuvem') setDaConta(undefined);
      await recarregar();
    });

  /** Enter faz a ação do campo e não envia a janela. */
  const noEnter = (acao?: () => unknown) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    acao?.();
  };
  const confirmarRemocao = (o: 'codigo' | 'nuvem', pergunta: string, botao: string) => (
    <div className="descarte" role="alert">
      <p>{pergunta}</p>
      <div className="acoes">
        <button type="button" autoFocus onClick={() => setRemovendo(undefined)}>
          Manter
        </button>
        <button type="button" className="perigo" onClick={() => void remover(o)}>
          {ocupado === 'remover' ? 'Removendo…' : botao}
        </button>
      </div>
    </div>
  );

  function redeLocal({ local }: ConexaoTela) {
    const guardado = local.codigoSalvo && !conexao.pedeCodigo;
    const digital = resultado?.certificadoNovo ?? local.certificadoNovo;
    return (
      <>
        <div className="grade">
          <Campo rotulo="IP da impressora" dica="Aparece na tela da impressora, nas configurações de rede.">
            <input
              value={valores.ip}
              inputMode="decimal"
              placeholder="192.168.0.10"
              maxLength={15}
              autoComplete="off"
              onKeyDown={noEnter()}
              onChange={(e) => editar({ ip: e.target.value })}
            />
          </Campo>
          <Campo rotulo="Número de série">
            <input
              value={valores.serie}
              maxLength={20}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onKeyDown={noEnter()}
              onChange={(e) => editar({ serie: e.target.value.toUpperCase() })}
            />
          </Campo>
          <Campo
            rotulo="Código de acesso"
            dica={
              guardado
                ? 'Código salvo. Deixe em branco para manter.'
                : local.precisaCodigo
                  ? 'O código guardado não pode mais ser lido. Digite de novo.'
                  : local.codigoSalvo
                    ? 'O IP ou o número de série mudou: digite o código de novo.'
                    : 'Fica guardado cifrado e não volta para a tela.'
            }
          >
            <input
              type="password"
              value={valores.codigo}
              maxLength={32}
              autoComplete="off"
              onKeyDown={noEnter()}
              onChange={(e) => editar({ codigo: e.target.value })}
            />
          </Campo>
        </div>
        {local.codigoSalvo &&
          (removendo === 'codigo' ? (
            confirmarRemocao('codigo', 'Remover o código de acesso? A leitura pela rede local para.', 'Remover código')
          ) : (
            <div className="botoes">
              <button type="button" onClick={() => setRemovendo('codigo')}>
                Remover código
              </button>
            </div>
          ))}
        {digital && (
          <div className="descarte" role="alert">
            <p className="aviso">
              O certificado da impressora mudou. Isso acontece em troca de placa ou atualização, mas também se outro aparelho estiver no lugar
              dela. Só confirme se souber o motivo.
            </p>
            <p className="nota digital">Certificado novo: {digital}</p>
            <div className="acoes">
              <button
                type="button"
                onClick={() =>
                  void fazer('confirmar', async () => {
                    await api('POST', `${rota}/certificado`, { digital });
                    setResultado(undefined);
                    await recarregar();
                  })
                }
              >
                {ocupado === 'confirmar' ? 'Confirmando…' : 'Confirmar certificado novo'}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  function daNuvem({ nuvem }: ConexaoTela) {
    const ligada = nuvem.conectada && !nuvem.precisaEntrar;
    const dias = Math.ceil((Date.parse(nuvem.expiraEm) - agora) / DIA_MS);
    const vencendo = ligada && dias <= 7;
    const atual = daConta?.find((i) => i.serie === valores.serieNuvem);
    return (
      <>
        <p className="nota">Este acesso não é oficial da Bambu e pode parar de funcionar.</p>
        {nuvem.precisaEntrar && <p className="aviso">O acesso à nuvem venceu ou não pode mais ser lido. Conecte a conta de novo.</p>}
        {ligada && (
          <p>
            Conta <strong>{nuvem.email}</strong>. Acesso válido até {new Date(nuvem.expiraEm).toLocaleDateString('pt-BR')}.
          </p>
        )}
        {vencendo && (
          <p className="aviso">
            {dias > 1 ? `O acesso vence em ${dias} dias.` : dias === 1 ? 'O acesso vence em 1 dia.' : 'O acesso vence hoje.'} Conecte de novo
            para não parar a leitura.
          </p>
        )}
        {etapa === 'email' && (
          <>
            <Campo rotulo="E-mail da conta da Bambu" dica="A Bambu envia um código para este e-mail. A senha nunca é pedida aqui.">
              <input
                type="email"
                value={email}
                maxLength={200}
                autoComplete="email"
                autoFocus
                onKeyDown={noEnter(enviarCodigo)}
                onChange={(e) => setEmail(e.target.value)}
              />
            </Campo>
            <div className="botoes">
              <button type="button" onClick={() => void enviarCodigo()}>
                {ocupado === 'codigo' ? 'Enviando…' : 'Enviar código'}
              </button>
              <button type="button" onClick={() => setEtapa(undefined)}>
                Voltar
              </button>
            </div>
          </>
        )}
        {etapa === 'codigo' && (
          <>
            <Campo rotulo="Código recebido" dica={`Enviado para ${email.trim()}. Veja também a caixa de spam.`}>
              <input
                value={codigoEmail}
                inputMode="numeric"
                maxLength={12}
                autoComplete="one-time-code"
                autoFocus
                onKeyDown={noEnter(entrar)}
                onChange={(e) => setCodigoEmail(e.target.value)}
              />
            </Campo>
            <div className="botoes">
              <button type="button" onClick={() => void entrar()}>
                {ocupado === 'entrar' ? 'Entrando…' : 'Entrar'}
              </button>
              <button type="button" onClick={() => setEtapa('email')}>
                Pedir outro código
              </button>
            </div>
          </>
        )}
        {ligada && !etapa && daConta && (
          <Campo
            rotulo="Qual impressora da conta é esta?"
            dica={daConta.length ? undefined : 'Nenhuma impressora nesta conta. Vincule a impressora no aplicativo da Bambu.'}
          >
            <select value={atual?.serie ?? ''} onChange={(e) => editar({ serieNuvem: e.target.value })}>
              <option value="" disabled>
                Escolha a impressora
              </option>
              {daConta.map((i) => (
                <option key={i.serie} value={i.serie}>
                  {[i.nome, i.modelo, i.serie].filter(Boolean).join(' · ')}
                </option>
              ))}
            </select>
          </Campo>
        )}
        {ligada && !etapa && !daConta && (
          <p>
            {valores.serieNuvem ? (
              <>
                Impressora com número de série <strong>{valores.serieNuvem}</strong>.
              </>
            ) : (
              'Falta escolher qual impressora da conta é esta.'
            )}
          </p>
        )}
        {!etapa &&
          (removendo === 'nuvem' ? (
            confirmarRemocao('nuvem', 'Desconectar a conta? A leitura pela nuvem para.', 'Desconectar')
          ) : (
            <div className="botoes">
              <button type="button" onClick={() => setEtapa('email')}>
                {ligada ? 'Conectar de novo' : 'Conectar conta'}
              </button>
              {ligada && !daConta && (
                <button type="button" onClick={() => void listar()}>
                  {ocupado === 'lista' ? 'Buscando…' : valores.serieNuvem ? 'Trocar impressora' : 'Escolher impressora'}
                </button>
              )}
              {(nuvem.conectada || nuvem.precisaEntrar) && (
                <button type="button" onClick={() => setRemovendo('nuvem')}>
                  Desconectar
                </button>
              )}
            </div>
          ))}
      </>
    );
  }

  return (
    // Os campos daqui não entram nos dados do formulário: a janela sabe da mudança por `pendente`.
    <fieldset className="conexao" onChange={(e) => e.stopPropagation()}>
      <legend>Conexão com a impressora</legend>
      <div>
        <Erro>{conexao.erro}</Erro>
        {!salva && !conexao.erro && <p className="nota">Carregando a conexão…</p>}
        {salva && (
          <>
            <div role="radiogroup" aria-label="Como ler a impressora">
              {OPCOES.map(([modo, nome, detalhe]) => (
                <label key={modo} className="opcao">
                  <input
                    type="radio"
                    // O nome só serve para as setas do teclado trocarem a opção.
                    name="modoConexao"
                    checked={valores.modo === modo}
                    onKeyDown={noEnter()}
                    onChange={() => {
                      setRemovendo(undefined);
                      editar({ modo });
                    }}
                  />
                  <span>
                    {nome}
                    <small className="nota">{detalhe}</small>
                  </span>
                </label>
              ))}
            </div>
            {valores.modo === 'nenhuma' && salva.modo !== 'nenhuma' && (
              <p className="aviso">Sem conexão, o fim de uma impressão em andamento não será percebido.</p>
            )}
            {valores.modo === 'local' && redeLocal(salva)}
            {valores.modo === 'nuvem' && daNuvem(salva)}
            <Erro>{erro}</Erro>
            {valores.modo !== 'nenhuma' && (
              <div>
                <button type="button" onClick={() => void testar()}>
                  {ocupado === 'testar' ? 'Testando…' : 'Testar conexão'}
                </button>
                <p className="nota">Os dados são salvos antes do teste.</p>
              </div>
            )}
            <div role="status">
              {ocupado === 'testar' && <p className="nota">Aguarde: o teste pode levar até um minuto.</p>}
              {resultado && (
                <ul className="testes">
                  {TESTES.map(([item, nome]) => (
                    <li key={item}>
                      <strong className={resultado[item].ok ? 'sucesso' : 'aviso'}>{resultado[item].ok ? 'Funcionou' : 'Falhou'}</strong>{' '}
                      {nome}: {resultado[item].texto}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </fieldset>
  );
}
