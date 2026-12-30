import { useState } from 'react';
import { AMS_MAX, api, CAMPOS_IMPRESSORA, ErroApi, type Impressora, reais, useDados, type Usuario } from './api.ts';
import { type Conexao, ConexaoImpressora, useConexao } from './ConexaoImpressora.tsx';
import { Campo, Dialogo, Erro, numero, Pagina, texto } from './ui.tsx';

const dadosImpressora = (d: FormData) => ({
  nome: texto(d, 'nome'),
  modelo: texto(d, 'modelo'),
  ams: d.has('temAms') ? numero(d, 'ams') : 0,
  valores: Object.fromEntries(CAMPOS_IMPRESSORA.map(([campo]) => [campo, numero(d, campo)])),
});

export function Impressoras({ usuario }: { usuario: Usuario }) {
  const { dados: impressoras, erro, recarregar } = useDados<Impressora[]>('/impressoras');
  const [editando, setEditando] = useState<Impressora | 'nova'>();
  const [excluindo, setExcluindo] = useState<Impressora>();
  const admin = usuario.papel === 'admin';

  return (
    <Pagina
      titulo="Impressoras"
      acao={
        admin && (
          <button className="principal" onClick={() => setEditando('nova')}>
            Nova impressora
          </button>
        )
      }
    >
      <Erro>{erro}</Erro>
      {impressoras?.length === 0 && (
        <p className="vazio">
          {admin
            ? 'Cadastre a primeira impressora para calcular com os valores dela.'
            : 'Peça a um administrador para cadastrar a primeira impressora.'}
        </p>
      )}
      <ul className="lista">
        {impressoras?.map((i) => (
          <li key={i.id}>
            <div className="descricao">
              <h2>
                {i.nome} {i.modelo && <span className="marca">{i.modelo}</span>}
              </h2>
              <p>{i.ams ? `AMS para ${i.ams} ${i.ams === 1 ? 'filamento' : 'filamentos'}` : 'Sem AMS'}</p>
              <p>
                {i.valores.potenciaW} W · {reais(i.valores.tarifaKwh)} por kWh · desgaste {reais(i.valores.desgasteHora)} por hora
              </p>
              <p>
                Mão de obra {reais(i.valores.maoDeObra)} · perdas {i.valores.perdasPct}% · lucro {i.valores.lucroPct}%
              </p>
            </div>
            {admin && (
              <div className="botoes">
                <button onClick={() => setEditando(i)} aria-label={`Editar ${i.nome}`}>
                  Editar
                </button>
                <button onClick={() => setExcluindo(i)} aria-label={`Excluir ${i.nome}`}>
                  Excluir
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {editando === 'nova' && <Formulario aoFechar={() => setEditando(undefined)} aoSalvar={recarregar} />}
      {editando && editando !== 'nova' && (
        <EditarImpressora impressora={editando} aoFechar={() => setEditando(undefined)} aoSalvar={recarregar} />
      )}
      {excluindo && <ExcluirImpressora impressora={excluindo} aoFechar={() => setExcluindo(undefined)} aoSalvar={recarregar} />}
    </Pagina>
  );
}

interface PropsJanela {
  impressora: Impressora;
  aoFechar: () => void;
  aoSalvar: () => Promise<void>;
}

function EditarImpressora(props: PropsJanela) {
  return <Formulario {...props} conexao={useConexao(props.impressora.id)} />;
}

function Formulario({ impressora, conexao, aoFechar, aoSalvar }: Omit<PropsJanela, 'impressora'> & { impressora?: Impressora; conexao?: Conexao }) {
  const [temAms, setTemAms] = useState(Boolean(impressora?.ams));
  return (
    <Dialogo
      titulo={impressora ? 'Editar impressora' : 'Nova impressora'}
      botao="Salvar"
      pendente={conexao?.alterado}
      aoFechar={aoFechar}
      aoEnviar={async (d) => {
        const dados = dadosImpressora(d);
        // Confere antes, para não salvar só uma parte.
        if (conexao?.falta) throw new Error(conexao.falta);
        await (impressora
          ? api('PUT', `/admin/impressoras/${impressora.id}`, dados)
          : api('POST', '/admin/impressoras', dados));
        await aoSalvar();
        await conexao?.salvar();
      }}
    >
      <div className="grade">
        <Campo rotulo="Nome">
          <input name="nome" defaultValue={impressora?.nome} maxLength={80} required />
        </Campo>
        <Campo rotulo="Marca e modelo (opcional)">
          <input name="modelo" defaultValue={impressora?.modelo} maxLength={80} />
        </Campo>
      </div>
      <label className="opcao">
        <input type="checkbox" name="temAms" checked={temAms} onChange={(e) => setTemAms(e.target.checked)} />
        Tem AMS (alimentador automático)
      </label>
      {temAms ? (
        <Campo rotulo="Quantos filamentos o AMS comporta" dica="Na Bancada, a impressora mostra um espaço para cada um.">
          <input
            name="ams"
            type="number"
            inputMode="numeric"
            min="1"
            max={AMS_MAX}
            step="1"
            defaultValue={impressora?.ams || 4}
            required
          />
        </Campo>
      ) : (
        <p className="nota">Sem AMS, a impressora recebe um rolo por vez.</p>
      )}
      <fieldset>
        <legend>Valores padrão desta impressora</legend>
        <div className="grade">
          {CAMPOS_IMPRESSORA.map(([campo, rotulo]) => (
            <Campo key={campo} rotulo={rotulo}>
              <input
                name={campo}
                type="number"
                inputMode="decimal"
                min="0"
                max={campo === 'perdasPct' ? 100 : undefined}
                step="any"
                defaultValue={impressora?.valores[campo]}
                required
              />
            </Campo>
          ))}
        </div>
      </fieldset>
      {conexao ? <ConexaoImpressora conexao={conexao} /> : <p className="nota">Salve a impressora para configurar a conexão.</p>}
    </Dialogo>
  );
}

function ExcluirImpressora({ impressora, aoFechar, aoSalvar }: PropsJanela) {
  const [pendencia, setPendencia] = useState(false);
  return (
    <Dialogo
      titulo={`Excluir ${impressora.nome}?`}
      botao="Excluir"
      perigo
      aoFechar={aoFechar}
      aoEnviar={async () => {
        try {
          await api('DELETE', `/admin/impressoras/${impressora.id}${pendencia ? '?confirmar=pendencia' : ''}`);
        } catch (e) {
          if (e instanceof ErroApi && e.codigo === 'pendencia') setPendencia(true);
          throw e;
        }
        await aoSalvar();
      }}
    >
      <p>Os valores padrão dela serão apagados. Os cálculos já salvos continuam como estão.</p>
      {pendencia && (
        <label className="opcao">
          <input type="checkbox" required />
          <span>Excluir mesmo assim, sem registrar o consumo</span>
        </label>
      )}
    </Dialogo>
  );
}
