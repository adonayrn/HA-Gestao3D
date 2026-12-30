/**
 * Gera em `gestao3d` a pasta do app para o Home Assistant, com as telas prontas.
 * É ela que a loja lê neste repositório: vai no commit da nova versão.
 * Uso: npm run ha:pacote
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const FONTE = 'homeassistant/gestao3d';
/** Não pode começar com `config.`: a loja lê como app toda pasta com `config.*` em YAML ou JSON, até `config.modelo.yaml`. */
const MODELO = `${FONTE}/modelo-config.yaml`;
const DA_FONTE = ['Dockerfile', 'DOCS.md', 'README.md', 'CHANGELOG.md', 'icon.png', 'logo.png', 'translations/pt-BR.yaml', 'translations/en.yaml'];
const PASTAS = { servidor: /\.ts$/, compartilhado: /\.ts$/, dist: /\.(html|js|css|svg|png|ico|woff2|webmanifest)$/ };
/** Sem estes, a pasta copiada estaria incompleta. */
const OBRIGATORIOS = ['servidor/ha.ts', 'dist/index.html'];

/** Só entra o que está na lista. Um arquivo inesperado interrompe, em vez de ser copiado ou ignorado. */
function listar(raiz: string, pasta: string, aceito: RegExp): string[] {
  if (!lstatSync(join(raiz, pasta), { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Falta a pasta ${pasta}.`);
  return readdirSync(join(raiz, pasta), { withFileTypes: true }).flatMap((item) => {
    const caminho = `${pasta}/${item.name}`;
    if (!item.name.startsWith('.')) {
      if (item.isDirectory()) return listar(raiz, caminho, aceito);
      if (item.isFile() && aceito.test(item.name)) return [caminho];
    }
    throw new Error(`Arquivo não permitido no pacote: ${caminho}. Remova e gere de novo.`);
  });
}

function conferirVersao(raiz: string) {
  const versao = /^version: "(\d+\.\d+\.\d+)"\s*$/m.exec(readFileSync(join(raiz, MODELO), 'utf8'))?.[1];
  if (!versao) throw new Error(`Informe em ${MODELO} a versão entre aspas, como version: "1.0.0".`);
  const titulos = readFileSync(join(raiz, FONTE, 'CHANGELOG.md'), 'utf8').split('\n').map((l) => l.trim());
  if (!titulos.includes(`## ${versao}`)) throw new Error(`Falta o título "## ${versao}" em ${FONTE}/CHANGELOG.md.`);
}

/** Apaga e recria `saida`. Devolve os caminhos copiados. Nada é apagado se faltar ou sobrar um arquivo. */
export function montarPacote(raiz: string, saida: string): string[] {
  const copias = new Map([
    ...['package.json', 'package-lock.json'].map((n) => [n, n] as const),
    ...Object.entries(PASTAS).flatMap(([pasta, aceito]) => listar(raiz, pasta, aceito).map((n) => [n, n] as const)),
    ...DA_FONTE.map((n) => [n, `${FONTE}/${n}`] as const),
    ['config.yaml', MODELO] as const,
  ]);
  for (const n of [...copias.values(), ...OBRIGATORIOS]) {
    if (!lstatSync(join(raiz, n), { throwIfNoEntry: false })?.isFile()) throw new Error(`Falta o arquivo ${n}.`);
  }
  conferirVersao(raiz);

  rmSync(saida, { recursive: true, force: true });
  for (const [destino, origem] of copias) {
    mkdirSync(dirname(join(saida, destino)), { recursive: true });
    copyFileSync(join(raiz, origem), join(saida, destino));
  }
  return [...copias.keys()];
}

if (import.meta.main) {
  const raiz = resolve(import.meta.dirname, '..');
  const saida = join(raiz, 'gestao3d');
  // Comando fixo: no Windows, `npm` precisa do interpretador.
  if (spawnSync('npm run build', { cwd: raiz, shell: true, stdio: 'inherit' }).status !== 0) {
    console.error('As telas não foram compiladas. O pacote não foi gerado.');
    process.exit(1);
  }
  try {
    const { length } = montarPacote(raiz, saida);
    console.log(`Pacote pronto, com ${length} arquivos: ${saida}\nPara publicar na loja, envie esta pasta no commit da versão.`);
  } catch (erro) {
    console.error(erro instanceof Error ? erro.message : erro);
    process.exit(1);
  }
}
