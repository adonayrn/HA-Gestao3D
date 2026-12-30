import { type ComponentType, useCallback, useEffect, useRef, useState } from 'react';
import { Administracao } from './Administracao.tsx';
import { api, ErroApi, mensagem, usePastas, type Usuario } from './api.ts';
import { Avisos } from './avisos.tsx';
import { Bancada } from './Bancada.tsx';
import { Busca } from './Busca.tsx';
import { Calculadora } from './Calculadora.tsx';
import { DefinirSenha, Login } from './Entrada.tsx';
import { Historico } from './Historico.tsx';
import { Impressoras } from './Impressoras.tsx';
import { esquecer } from './memoria.ts';
import { Pecas } from './Pecas.tsx';
import { Dialogo, Erro, Icone, type NomeIcone } from './ui.tsx';

/** No celular, as páginas com `extra` ficam dentro de "Mais". */
const PAGINAS: { rota: NomeIcone; nome: string; Tela: ComponentType<{ usuario: Usuario; sub: string }>; extra?: boolean; admin?: boolean }[] = [
  { rota: 'bancada', nome: 'Bancada', Tela: Bancada },
  { rota: 'historico', nome: 'Histórico', Tela: Historico },
  { rota: 'calculadora', nome: 'Calculadora', Tela: Calculadora },
  { rota: 'pecas', nome: 'Acervo STL', Tela: Pecas, extra: true },
  { rota: 'impressoras', nome: 'Impressoras', Tela: Impressoras, extra: true },
  { rota: 'administracao', nome: 'Admin', Tela: Administracao, extra: true, admin: true },
];

function useRota() {
  const ler = () => window.location.hash.replace(/^#\//, '');
  const [rota, setRota] = useState(ler);
  useEffect(() => {
    const mudou = () => setRota(ler());
    window.addEventListener('hashchange', mudou);
    return () => window.removeEventListener('hashchange', mudou);
  }, []);
  return rota;
}

interface PropsMenu {
  paginas: typeof PAGINAS;
  atual: (typeof PAGINAS)[number];
  /** O que vem depois da página no endereço, como a pasta do Acervo. */
  sub: string;
}

function Menu({ paginas, atual, sub }: PropsMenu) {
  const { dados } = usePastas();
  const [aberto, setAberto] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!aberto) return;
    const fora = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setAberto(false);
    };
    const tecla = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAberto(false);
    };
    document.addEventListener('pointerdown', fora);
    document.addEventListener('keydown', tecla);
    return () => {
      document.removeEventListener('pointerdown', fora);
      document.removeEventListener('keydown', tecla);
    };
  }, [aberto]);

  const link = (p: (typeof PAGINAS)[number]) => (
    <a key={p.rota} href={`#/${p.rota}`} aria-current={p === atual && !sub ? 'page' : undefined} onClick={() => setAberto(false)}>
      <Icone nome={p.rota} />
      <span>{p.nome}</span>
    </a>
  );
  const pasta = (destino: string, nome: string, total: number) => (
    <a
      key={destino}
      href={`#/pecas/${destino}`}
      title={nome}
      aria-current={atual.rota === 'pecas' && sub === destino ? 'page' : undefined}
      onClick={() => setAberto(false)}
    >
      <Icone nome="pasta" />
      <span>{nome}</span>
      <small aria-label={total === 1 ? '1 peça' : `${total} peças`}>{total}</small>
    </a>
  );
  const pastas = dados && dados.pastas.length > 0 && (
    <div key="pastas" className="pastas" role="group" aria-label="Pastas do Acervo STL">
      {dados.pastas.map((p) => pasta(String(p.id), p.nome, p.total))}
      {dados.semPasta > 0 && pasta('sem-pasta', 'Sem pasta', dados.semPasta)}
    </div>
  );
  return (
    <nav aria-label="Menu principal" ref={ref}>
      {paginas.filter((p) => !p.extra).map(link)}
      <button
        className={atual.extra ? 'atual' : undefined}
        aria-expanded={aberto}
        aria-controls="menu-mais"
        onClick={() => setAberto(!aberto)}
      >
        <Icone nome="mais" />
        <span>Mais</span>
      </button>
      <div id="menu-mais" className={aberto ? 'extras aberto' : 'extras'}>
        {paginas.filter((p) => p.extra).map((p) => (p.rota === 'pecas' ? [link(p), pastas] : link(p)))}
      </div>
    </nav>
  );
}

export function App() {
  const rota = useRota();
  // undefined: verificando; null: sem login.
  const [usuario, setUsuario] = useState<Usuario | null>();
  const [erro, setErro] = useState('');
  const [saindo, setSaindo] = useState(false);

  /** Muda a cada resultado de busca aberto, para a página ler de novo o que deve mostrar. */
  const [visita, setVisita] = useState(0);
  const verificar = useCallback(
    () =>
      api<Usuario>('GET', '/eu').then(
        (u) => {
          setErro('');
          setUsuario(u);
        },
        (e: unknown) => (e instanceof ErroApi && e.status === 401 ? setUsuario(null) : setErro(mensagem(e))),
      ),
    [],
  );
  useEffect(() => {
    const encerrou = () => {
      esquecer();
      setUsuario(null);
    };
    window.addEventListener('sessao-encerrada', encerrou);
    void verificar();
    return () => window.removeEventListener('sessao-encerrada', encerrou);
  }, [verificar]);

  if (rota.startsWith('acesso/')) return <DefinirSenha token={rota.slice('acesso/'.length)} />;
  if (erro) {
    return (
      <main className="entrada">
        <Erro>{erro}</Erro>
        <div className="botoes">
          <button onClick={() => void verificar()}>Tentar de novo</button>
        </div>
      </main>
    );
  }
  if (usuario === undefined) return <p className="carregando">Carregando…</p>;
  if (usuario === null) return <Login aoEntrar={verificar} />;

  const visiveis = PAGINAS.filter((p) => !p.admin || usuario.papel === 'admin');
  const [pagina, sub = ''] = rota.split('/');
  const atual = visiveis.find((p) => p.rota === pagina) ?? visiveis[0]!;

  return (
    <div className="moldura">
      <header className="topo">
        <strong>Gestão 3D</strong>
        <Busca
          aoIr={(destino) => {
            window.location.hash = `#/${destino}`;
            setVisita(visita + 1);
          }}
        />
        {usuario.painel ? (
          <span className="nome-usuario">{usuario.nome}</span>
        ) : (
          <button className="discreto sair" onClick={() => setSaindo(true)}>
            <span className="nome-usuario">{usuario.nome}</span>
            <Icone nome="sair" />
            <span>Sair</span>
          </button>
        )}
      </header>
      <Menu paginas={visiveis} atual={atual} sub={sub} />
      <main>
        <atual.Tela key={`${atual.rota}-${visita}`} usuario={usuario} sub={sub} />
        <Avisos />
      </main>
      {saindo && (
        <Dialogo
          titulo="Sair do sistema"
          botao="Sair"
          aoFechar={() => setSaindo(false)}
          aoEnviar={async (d) => {
            if (d.get('todos')) await api('POST', '/auth/revoke-sessions');
            await api('POST', '/auth/sign-out');
            esquecer();
            setUsuario(null);
          }}
        >
          <label className="opcao">
            <input type="checkbox" name="todos" />
            <span>Sair também dos outros aparelhos</span>
          </label>
        </Dialogo>
      )}
    </div>
  );
}
