import { type FormEvent, useState } from 'react';
import { type Acesso, api, type Configuracao, dataHora, type LinkSenha, mensagem, type RegistroAuditoria, useDados, type Usuario } from './api.ts';
import { CopiaBanco } from './CopiaBanco.tsx';
import { Campo, Dialogo, Erro, gramas, Pagina, texto } from './ui.tsx';

/** O navegador só libera a área de transferência em https ou localhost. Na rede interna, copia pelo campo selecionado. */
async function copiar(texto: string) {
  if (window.isSecureContext) return navigator.clipboard.writeText(texto);
  document.querySelector<HTMLInputElement>('.link input')?.select();
  if (!document.execCommand('copy')) throw new Error('Não foi possível copiar.');
}

export function Administracao({ usuario }: { usuario: Usuario }) {
  const doHa = usuario.homeAssistant;
  const { dados: acessos, erro, recarregar } = useDados<Acesso[]>('/admin/acessos');
  const auditoria = useDados<RegistroAuditoria[]>('/admin/auditoria');
  const { dados: config, erro: erroConfig } = useDados<Configuracao>('/configuracao');
  const [autorizando, setAutorizando] = useState(false);
  const [removendo, setRemovendo] = useState<Acesso>();
  const [pedindoLink, setPedindoLink] = useState<Acesso>();
  const [link, setLink] = useState<LinkSenha & { email: string }>();
  const [copiado, setCopiado] = useState(false);

  const atualizar = () => Promise.all([recarregar(), auditoria.recarregar()]);

  return (
    <Pagina
      titulo="Administração"
      acao={
        !doHa && (
          <button className="principal" onClick={() => setAutorizando(true)}>
            Autorizar pessoa
          </button>
        )
      }
    >
      <h2>Quem pode entrar</h2>
      {doHa && (
        <p className="nota">
          São os usuários do Home Assistant, e os administradores de lá são os daqui. Para incluir, remover ou mudar alguém, use Configurações
          &gt; Pessoas no Home Assistant.
        </p>
      )}
      <Erro>{erro}</Erro>
      {link && (
        <div className="link" role="status">
          <p>
            Envie este link para {link.email}. Vale até {dataHora(link.expiraEm)} e só uma vez.
          </p>
          <input readOnly value={link.url} aria-label="Link de acesso" onFocus={(e) => e.target.select()} />
          <button
            onClick={() =>
              void copiar(link.url).then(
                () => setCopiado(true),
                () => setCopiado(false),
              )
            }
          >
            {copiado ? 'Copiado' : 'Copiar link'}
          </button>
        </div>
      )}
      <ul className="lista">
        {acessos?.map((a) => (
          <li key={a.id}>
            <div className="descricao">
              <h3>{doHa ? a.nome : a.email}</h3>
              <p>
                {a.papel === 'admin' ? 'Administrador' : 'Usuário'} ·{' '}
                {doHa ? a.email || 'Sem usuário e senha: entra só pela barra lateral' : (a.nome ?? 'Ainda não entrou')}
              </p>
            </div>
            {!doHa && (
              <div className="botoes">
                <button onClick={() => setPedindoLink(a)} aria-label={`Gerar link de senha para ${a.email}`}>
                  Link de senha
                </button>
                <button onClick={() => setRemovendo(a)} aria-label={`Remover ${a.email}`}>
                  Remover
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <h2>Aviso de estoque</h2>
      <Erro>{erroConfig}</Erro>
      {config && <FormConfiguracao config={config} aoSalvar={auditoria.recarregar} />}

      <CopiaBanco aoMudar={auditoria.recarregar} />

      <h2>Auditoria</h2>
      <Erro>{auditoria.erro}</Erro>
      <ul className="lista compacta">
        {auditoria.dados?.map((r) => (
          <li key={r.id}>
            <div className="descricao">
              <p>
                <strong>{r.acao}</strong> {r.detalhe}
              </p>
              <p>
                {dataHora(r.criadoEm)}, por {r.email}
              </p>
            </div>
          </li>
        ))}
      </ul>

      {autorizando && (
        <Dialogo
          titulo="Autorizar pessoa"
          botao="Autorizar"
          aoFechar={() => setAutorizando(false)}
          aoEnviar={async (d) => {
            await api('POST', '/admin/acessos', { email: texto(d, 'email'), papel: texto(d, 'papel') });
            await atualizar();
          }}
        >
          <Campo rotulo="E-mail">
            <input name="email" type="email" maxLength={254} required />
          </Campo>
          <Campo rotulo="Perfil" dica="Administradores também gerenciam acessos e valores padrão.">
            <select name="papel" defaultValue="usuario">
              <option value="usuario">Usuário</option>
              <option value="admin">Administrador</option>
            </select>
          </Campo>
          <p className="nota">A pessoa pode entrar com Google usando este e-mail ou criar uma senha pelo link que você gerar.</p>
        </Dialogo>
      )}
      {pedindoLink && (
        <Dialogo
          titulo="Gerar link de senha"
          botao="Gerar link"
          aoFechar={() => setPedindoLink(undefined)}
          aoEnviar={async () => {
            const novo = await api<LinkSenha>('POST', `/admin/acessos/${pedindoLink.id}/link`);
            setCopiado(false);
            setLink({ ...novo, email: pedindoLink.email });
            await auditoria.recarregar();
          }}
        >
          <p>Quem abrir o link define a senha de {pedindoLink.email}. Links anteriores deixam de valer.</p>
        </Dialogo>
      )}
      {removendo && (
        <Dialogo
          titulo="Remover acesso?"
          botao="Remover"
          perigo
          aoFechar={() => setRemovendo(undefined)}
          aoEnviar={async () => {
            await api('DELETE', `/admin/acessos/${removendo.id}`);
            await atualizar();
          }}
        >
          <p>{removendo.email} sai do sistema na hora. As movimentações que registrou continuam no histórico.</p>
        </Dialogo>
      )}
    </Pagina>
  );
}

function FormConfiguracao({ config, aoSalvar }: { config: Configuracao; aoSalvar: () => Promise<void> }) {
  const [estado, setEstado] = useState<{ erro?: string; ok?: boolean }>({});

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    try {
      await api('PUT', '/admin/configuracao', {
        estoqueMinimoG: gramas(d, 'estoqueMinimo'),
      });
      setEstado({ ok: true });
      await aoSalvar();
    } catch (falha) {
      setEstado({ erro: mensagem(falha) });
    }
  }

  return (
    <form onSubmit={salvar} onChange={() => setEstado({})}>
      <div className="grade">
        <Campo rotulo="Avisar carretel abaixo de (kg)" dica="Vale para cada carretel. Os valores do cálculo ficam no menu Impressoras.">
          <input
            name="estoqueMinimo"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            defaultValue={config.estoqueMinimoG / 1000}
            required
          />
        </Campo>
      </div>
      <Erro>{estado.erro}</Erro>
      <div className="acoes">
        {estado.ok && (
          <span className="sucesso" role="status">
            Aviso salvo
          </span>
        )}
        <button>Salvar aviso</button>
      </div>
    </form>
  );
}
