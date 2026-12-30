import { type FormEvent, type ReactNode, useState } from 'react';
import { api, entrar as abrirSessao, ErroApi, mensagem, type OpcoesLogin, useDados } from './api.ts';
import { Campo, Erro, texto } from './ui.tsx';

export function Moldura({ titulo, children }: { titulo: string; children: ReactNode }) {
  return (
    <main className="entrada">
      <img src="icone.svg" alt="" width="48" height="48" />
      <h1>{titulo}</h1>
      {children}
    </main>
  );
}

const MostrarSenha = ({ marcado, aoMudar }: { marcado: boolean; aoMudar: (v: boolean) => void }) => (
  <label className="opcao">
    <input type="checkbox" checked={marcado} onChange={(e) => aoMudar(e.target.checked)} />
    <span>Mostrar senha</span>
  </label>
);

function LogoGoogle() {
  return (
    <svg viewBox="0 0 48 48" width="20" height="20" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.500c3.500 0 6.700 1.200 9.200 3.600l6.900-6.900C35.900 2.400 30.500 0 24 0 14.600 0 6.500 5.400 2.600 13.200l8 6.200C12.400 13.700 17.700 9.500 24 9.500z" />
      <path fill="#4285F4" d="M47 24.600c0-1.600-.2-3.100-.4-4.600H24v9h12.900c-.6 3-2.200 5.500-4.700 7.200l7.700 6C44.400 38 47 31.800 47 24.600z" />
      <path fill="#FBBC05" d="M10.500 28.600c-.5-1.500-.8-3-.8-4.600s.3-3.200.8-4.600l-8-6.200C.9 16.500 0 20.100 0 24s.9 7.500 2.600 10.800z" />
      <path fill="#34A853" d="M24 48c6.500 0 11.900-2.100 15.900-5.800l-7.700-6c-2.200 1.500-4.900 2.300-8.200 2.300-6.300 0-11.600-4.200-13.500-9.900l-8 6.200C6.500 42.600 14.600 48 24 48z" />
    </svg>
  );
}

// O retorno do Google com falha chega como "?error=...". O texto recebido nunca é exibido.
const falhouNoGoogle = new URLSearchParams(window.location.search).has('error');
if (falhouNoGoogle) window.history.replaceState(null, '', window.location.pathname);

export function Login({ aoEntrar }: { aoEntrar: () => Promise<void> }) {
  const { dados: opcoes, erro: semOpcoes } = useDados<OpcoesLogin>('/opcoes-login');
  const doHa = opcoes?.homeAssistant;
  const [erro, setErro] = useState(
    falhouNoGoogle ? 'Não foi possível entrar com o Google. Confirme com o administrador se o seu e-mail está autorizado.' : '',
  );
  const [enviando, setEnviando] = useState(false);
  const [mostrar, setMostrar] = useState(false);

  async function tentar(acao: () => Promise<void>) {
    if (enviando) return;
    setErro('');
    setEnviando(true);
    try {
      await acao();
    } catch (e) {
      const status = e instanceof ErroApi ? e.status : 0;
      if (status === 401) setErro(doHa ? 'Usuário ou senha incorretos.' : 'E-mail ou senha incorretos.');
      else if (status === 429) setErro('Muitas tentativas. Aguarde um minuto e tente de novo.');
      else setErro(mensagem(e));
    }
    setEnviando(false);
  }

  function entrar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    void tentar(async () => {
      await abrirSessao(texto(d, 'email'), String(d.get('senha')));
      await aoEntrar();
    });
  }

  const google = () =>
    tentar(async () => {
      const { url } = await api<{ url: string }>('POST', '/auth/sign-in/social', {
        provider: 'google',
        callbackURL: '/',
        errorCallbackURL: '/',
      });
      window.location.assign(url);
    });

  // Sem a resposta não se sabe qual login pedir. Se ela falhar, vale o por e-mail.
  if (!opcoes && !semOpcoes) return <p className="carregando">Carregando…</p>;
  if (opcoes?.painel) {
    return (
      <Moldura titulo="Gestão 3D">
        <Erro>O Home Assistant não informou quem você é. Recarregue a página ou saia do Home Assistant e entre de novo.</Erro>
        <button className="principal largo" onClick={() => void aoEntrar()}>
          Tentar de novo
        </button>
      </Moldura>
    );
  }
  return (
    <Moldura titulo="Gestão 3D">
      {opcoes?.google && (
        <>
          <button className="largo" onClick={() => void google()}>
            <LogoGoogle /> Entrar com Google
          </button>
          <p className="ou">ou</p>
        </>
      )}
      <form onSubmit={entrar}>
        {doHa ? (
          <Campo rotulo="Usuário do Home Assistant">
            <input name="email" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={200} required />
          </Campo>
        ) : (
          <Campo rotulo="E-mail">
            <input name="email" type="email" autoComplete="username" required />
          </Campo>
        )}
        <Campo rotulo="Senha">
          <input name="senha" type={mostrar ? 'text' : 'password'} autoComplete="current-password" spellCheck={false} required />
        </Campo>
        <MostrarSenha marcado={mostrar} aoMudar={setMostrar} />
        <Erro>{erro}</Erro>
        <button className="principal largo">{enviando ? 'Entrando…' : 'Entrar'}</button>
      </form>
      <p className="nota">
        {doHa
          ? 'Use o mesmo usuário e a mesma senha do Home Assistant.'
          : 'Só e-mails autorizados entram. Esqueceu a senha? Peça um novo link ao administrador.'}
      </p>
    </Moldura>
  );
}

export function DefinirSenha({ token }: { token: string }) {
  const [erro, setErro] = useState('');
  const [pronto, setPronto] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [mostrar, setMostrar] = useState(false);
  const tipo = mostrar ? 'text' : 'password';

  async function salvar(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (enviando) return;
    const d = new FormData(e.currentTarget);
    const senha = String(d.get('senha'));
    if (senha !== d.get('repetir')) return setErro('As senhas não são iguais.');
    setErro('');
    setEnviando(true);
    try {
      await api('POST', '/acesso/definir-senha', { token, nome: texto(d, 'nome'), senha });
      setPronto(true);
    } catch (falha) {
      setErro(mensagem(falha));
    }
    setEnviando(false);
  }

  if (pronto) {
    return (
      <Moldura titulo="Senha definida">
        <a className="botao principal largo" href="#/bancada">
          Entrar no sistema
        </a>
      </Moldura>
    );
  }
  return (
    <Moldura titulo="Defina sua senha">
      <form onSubmit={salvar}>
        <Campo rotulo="Seu nome">
          <input name="nome" autoComplete="name" minLength={2} maxLength={80} required />
        </Campo>
        <Campo rotulo="Nova senha" dica="Use 12 caracteres ou mais. Uma frase é fácil de lembrar.">
          <input name="senha" type={tipo} autoComplete="new-password" spellCheck={false} minLength={12} maxLength={128} required />
        </Campo>
        <Campo rotulo="Repita a senha">
          <input name="repetir" type={tipo} autoComplete="new-password" spellCheck={false} required />
        </Campo>
        <MostrarSenha marcado={mostrar} aoMudar={setMostrar} />
        <Erro>{erro}</Erro>
        <button className="principal largo">{enviando ? 'Salvando…' : 'Definir senha'}</button>
      </form>
    </Moldura>
  );
}
