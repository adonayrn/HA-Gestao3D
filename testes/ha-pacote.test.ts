import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { montarPacote } from '../scripts/ha-pacote.ts';

const FONTE = 'homeassistant/gestao3d';
const DO_PROJETO = [
  'package.json', 'package-lock.json', 'servidor/ha.ts', 'servidor/bambu/local.ts', 'compartilhado/rede.ts',
  'dist/index.html', 'dist/icone.svg', 'dist/assets/index-abc.js', 'dist/assets/index-abc.css',
];
const DA_FONTE = ['Dockerfile', 'DOCS.md', 'README.md', 'CHANGELOG.md', 'icon.png', 'logo.png', 'translations/pt-BR.yaml', 'translations/en.yaml'];

/** Projeto fictício completo, com o que nunca pode entrar no pacote. */
function preparar(t: TestContext) {
  const raiz = mkdtempSync(join(tmpdir(), 'gestao3d-pacote-'));
  t.after(() => rmSync(raiz, { recursive: true, force: true }));
  const gravar = (caminho: string, texto = caminho) => {
    mkdirSync(dirname(join(raiz, caminho)), { recursive: true });
    writeFileSync(join(raiz, caminho), texto);
  };
  for (const n of [...DO_PROJETO, ...DA_FONTE.map((f) => `${FONTE}/${f}`)]) gravar(n);
  gravar(`${FONTE}/modelo-config.yaml`, 'name: Teste\nversion: "1.2.3"\n');
  gravar(`${FONTE}/CHANGELOG.md`, '# Novidades\r\n\r\n## 1.2.3\r\n');
  for (const n of ['.env', '.env.impressora', 'dados/gestao3d.sqlite', 'apk/app.apk', 'testes/a.test.ts', `${FONTE}/rascunho.txt`]) gravar(n, 'PRIVADO');
  const saida = join(raiz, 'gestao3d');
  return { raiz, saida, gravar, montar: () => montarPacote(raiz, saida) };
}
const arquivosDe = (pasta: string) =>
  readdirSync(pasta, { recursive: true, withFileTypes: true })
    .filter((i) => i.isFile())
    .map((i) => join(i.parentPath, i.name).slice(pasta.length + 1).replaceAll('\\', '/'))
    .sort();

test('o pacote tem só o que está na lista e apaga o anterior', (t) => {
  const a = preparar(t);
  a.gravar('gestao3d/antigo.js');
  a.gravar('outro.txt');
  const esperados = [...DO_PROJETO, ...DA_FONTE, 'config.yaml'].sort();
  assert.deepEqual(a.montar().sort(), esperados);
  assert.deepEqual(arquivosDe(a.saida), esperados);
  assert.ok(!esperados.some((n) => readFileSync(join(a.saida, n), 'utf8').includes('PRIVADO')));
  assert.ok(existsSync(join(a.raiz, 'outro.txt')), 'só a pasta do app é apagada');
});

test('arquivo estranho interrompe e mantém o pacote anterior', (t) => {
  for (const estranho of ['servidor/chave.pem', 'servidor/.env', 'servidor/.oculta/a.ts', 'compartilhado/dados.sqlite', 'dist/assets/index.js.map']) {
    const a = preparar(t);
    a.montar();
    a.gravar(estranho);
    const mostrado = estranho.replace('/a.ts', '');
    assert.throws(a.montar, (e: Error) => e.message.includes(`não permitido no pacote: ${mostrado}.`), estranho);
    assert.ok(existsSync(join(a.saida, 'config.yaml')));
  }
});

test('link simbólico interrompe', (t) => {
  const a = preparar(t);
  // "junction" não exige permissão especial no Windows.
  symlinkSync(join(a.raiz, 'dados'), join(a.raiz, 'servidor', 'atalho'), 'junction');
  assert.throws(a.montar, /servidor\/atalho/);
});

test('falta de arquivo ou de título da versão interrompe', (t) => {
  for (const falta of ['servidor/ha.ts', 'dist/index.html', 'package-lock.json', `${FONTE}/icon.png`, `${FONTE}/modelo-config.yaml`]) {
    const a = preparar(t);
    rmSync(join(a.raiz, falta));
    assert.throws(a.montar, (e: Error) => e.message === `Falta o arquivo ${falta}.`, falta);
  }
  const a = preparar(t);
  a.gravar(`${FONTE}/CHANGELOG.md`, '## 1.2.2\n');
  assert.throws(a.montar, /Falta o título "## 1\.2\.3"/);
  a.gravar(`${FONTE}/modelo-config.yaml`, 'version: 1.2.3\n');
  assert.throws(a.montar, /versão entre aspas/);
  assert.ok(!existsSync(a.saida));
});

test('a loja encontra só um app no repositório: a pasta gestao3d', () => {
  const raiz = join(import.meta.dirname, '..');
  const git = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: raiz, encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  // A mesma busca do Supervisor: `**/config.*`, com estas terminações, fora de pastas ocultas.
  const apps = git.stdout.split('\n').filter((n) => /(^|\/)config\.([^/]*\.)?(ya?ml|json)$/.test(n) && !/(^|\/)\./.test(n) && existsSync(join(raiz, n)));
  assert.deepEqual(apps, ['gestao3d/config.yaml']);
});
