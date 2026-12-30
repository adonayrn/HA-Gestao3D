import { type FormEvent, useState } from 'react';
import { api, type Copia, dataHora, mensagem, useDados } from './api.ts';
import { Campo, Erro, texto } from './ui.tsx';

type Destino = NonNullable<Copia['config']>['destino'];

const megabytes = (b: number) => `${(b / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`;

/** Destino, agenda e resultado da cópia do banco de dados. */
export function CopiaBanco({ aoMudar }: { aoMudar: () => Promise<void> }) {
  const { dados, erro, recarregar } = useDados<Copia>('/admin/copia');
  return (
    <>
      <h2>Cópia do banco de dados</h2>
      <Erro>{erro}</Erro>
      {dados && (
        <Formulario
          copia={dados}
          aoMudar={async () => {
            await Promise.all([recarregar(), aoMudar()]);
          }}
        />
      )}
    </>
  );
}

function Formulario({ copia, aoMudar }: { copia: Copia; aoMudar: () => Promise<void> }) {
  const { config, estado, homeAssistant } = copia;
  const [destino, setDestino] = useState<Destino | undefined>(config?.destino);
  const [ocupado, setOcupado] = useState<'salvar' | 'copiar'>();
  const [erro, setErro] = useState('');
  const [mudou, setMudou] = useState(false);

  const opcoes: [Destino, string, string, boolean][] = [
    ['local', 'Este computador', 'Outra pasta, disco externo ou pen drive', true],
    ['onedrive', 'OneDrive', copia.onedrive ?? 'Não encontrado. Instale o OneDrive e entre na sua conta.', Boolean(copia.onedrive)],
    [
      'google',
      'Google Drive',
      copia.google ?? 'Não encontrado. Instale o Google Drive para computador e entre na sua conta.',
      Boolean(copia.google),
    ],
  ];

  async function fazer(tipo: 'salvar' | 'copiar', acao: () => Promise<unknown>) {
    setErro('');
    setOcupado(tipo);
    try {
      await acao();
      if (tipo === 'salvar') setMudou(false);
    } catch (falha) {
      setErro(mensagem(falha));
    }
    await aoMudar();
    setOcupado(undefined);
  }

  function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    void fazer('salvar', () =>
      api('PUT', '/admin/copia', {
        destino: homeAssistant ? 'local' : texto(d, 'destino'),
        pasta: homeAssistant ? homeAssistant.pasta : texto(d, 'pasta'),
        frequencia: texto(d, 'frequencia'),
        manter: Number(texto(d, 'manter')),
      }),
    );
  }

  return (
    <form
      onSubmit={salvar}
      onChange={() => {
        setErro('');
        setMudou(true);
      }}
    >
      {homeAssistant ? (
        <>
          <p className="nota">
            O banco em uso fica no Home Assistant e entra no backup dele. Esta cópia leva estoque, histórico, arquivos 3D e contas, e fica no
            mesmo aparelho: guarde uma também fora dele.
          </p>
          <div className="destinos">
            <div className="opcao">
              <span>
                Pasta das cópias
                <small className="nota">{homeAssistant.pasta}</small>
              </span>
            </div>
          </div>
        </>
      ) : (
        <>
          <p className="nota">
            O banco em uso continua neste computador. A cópia leva estoque, histórico, arquivos 3D e contas: escolha uma pasta que só pessoas de
            confiança acessem.
          </p>
          <fieldset className="destinos">
            <legend>Onde guardar a cópia</legend>
            {opcoes.map(([valor, nome, detalhe, disponivel]) => (
              <label key={valor} className="opcao">
                <input
                  type="radio"
                  name="destino"
                  value={valor}
                  required
                  // Quem já usava o destino continua vendo a escolha, mesmo com o programa fechado.
                  disabled={!disponivel && config?.destino !== valor}
                  checked={destino === valor}
                  onChange={() => setDestino(valor)}
                />
                <span>
                  {nome}
                  <small className="nota">{detalhe}</small>
                </span>
              </label>
            ))}
          </fieldset>
        </>
      )}
      <div className="grade">
        {!homeAssistant && destino === 'local' && (
          <Campo rotulo="Pasta" dica="Caminho completo de uma pasta que já existe.">
            <input name="pasta" defaultValue={config?.pasta} placeholder="D:\Copias\Gestao3D" maxLength={400} required />
          </Campo>
        )}
        <Campo rotulo="Quando copiar">
          <select name="frequencia" defaultValue={config?.frequencia ?? 'dia'}>
            <option value="dia">Todo dia</option>
            <option value="semana">Toda semana</option>
            <option value="manual">Só quando eu pedir</option>
          </select>
        </Campo>
        <Campo rotulo="Cópias guardadas" dica="As mais antigas são apagadas.">
          <select name="manter" defaultValue={config?.manter ?? 7}>
            {[...new Set([7, 15, 30, config?.manter ?? 7])]
              .sort((a, b) => a - b)
              .map((n) => (
                <option key={n} value={n}>
                  {n} últimas
                </option>
              ))}
          </select>
        </Campo>
      </div>
      <Erro>{erro || (estado.erro && `A última tentativa falhou: ${estado.erro}`)}</Erro>
      <p className="nota" role="status">
        {ocupado
          ? 'Aguarde, isso pode levar alguns segundos…'
          : estado.ultimaEm
            ? `Última cópia: ${dataHora(estado.ultimaEm)}, ${estado.arquivo} (${megabytes(estado.bytes ?? 0)}).`
            : config
              ? 'Nenhuma cópia feita ainda neste destino.'
              : homeAssistant
                ? 'Nenhuma cópia é feita até você salvar.'
                : 'Nenhuma cópia é feita até você escolher o destino e salvar.'}
      </p>
      <div className="botoes">
        <button className="principal" disabled={Boolean(ocupado)}>
          Salvar
        </button>
        {config && !mudou && (
          <button type="button" disabled={Boolean(ocupado)} onClick={() => void fazer('copiar', () => api('POST', '/admin/copia/agora'))}>
            Copiar agora
          </button>
        )}
      </div>
    </form>
  );
}
