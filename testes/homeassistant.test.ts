import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test, type TestContext } from 'node:test';
import { garantirAdmin } from '../servidor/acessos.ts';
import { criarApp } from '../servidor/app.ts';
import { criarAuth } from '../servidor/auth.ts';
import { contarSegredosIlegiveis } from '../servidor/bambu/conexoes.ts';
import { ipAceito } from '../servidor/bambu/local.ts';
import { cifrar } from '../servidor/bambu/segredos.ts';
import { abrirBanco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';
import { copiarAgora, DadosCopia, salvarCopia } from '../servidor/copia.ts';
import { enderecosDoHa, importarBanco, lerOpcoes, NOME_BANCO, resolverSegredo } from '../servidor/homeassistant.ts';
import { adminAnterior, gravarUsuarios, usuarioPorId } from '../servidor/usuarios-ha.ts';

const ADMIN = 'admin@exemplo.test';
const ENDERECO = 'http://192.168.0.10:3000';
const SEGREDO = 'segredo-somente-de-teste-'.padEnd(40, 'x');

function pastaTemporaria(t: TestContext) {
  const raiz = realpathSync(mkdtempSync(join(tmpdir(), 'gestao3d-ha-')));
  let fechar = () => {};
  t.after(() => {
    fechar();
    rmSync(raiz, { recursive: true, force: true });
  });
  const criar = (nome: string) => {
    mkdirSync(join(raiz, nome), { recursive: true });
    return join(raiz, nome);
  };
  /** O Windows não apaga um banco aberto: ele fecha antes, mesmo se o teste falhar. */
  const fecharAntes = (db: DatabaseSync) => void (fechar = () => db.close());
  return { raiz, criar, fecharAntes };
}

/** Guarda o que iria para o Registro do app. */
function registro(t: TestContext) {
  const linhas: string[] = [];
  for (const nivel of ['log', 'warn', 'error'] as const) t.mock.method(console, nivel, (...a: unknown[]) => void linhas.push(a.join(' ')));
  return { linhas, texto: () => linhas.join('\n'), limpar: () => void (linhas.length = 0) };
}

const configDe = (banco: string, extra = {}) =>
  lerConfig({ BETTER_AUTH_SECRET: SEGREDO, ADMIN_EMAIL: ADMIN, APP_URL: ENDERECO, DB_PATH: banco, ...extra });

describe('opções do app', () => {
  const ler = (t: TestContext, conteudo: unknown) => {
    const arquivo = join(pastaTemporaria(t).raiz, 'options.json');
    writeFileSync(arquivo, typeof conteudo === 'string' ? conteudo : JSON.stringify(conteudo));
    return lerOpcoes(arquivo);
  };
  const validas = { admin_email: ADMIN, endereco: ENDERECO };

  test('válidas, com os padrões e sem as chaves desconhecidas', (t) => {
    assert.deepEqual(ler(t, { ...validas, admin_email: ' Admin@Exemplo.test ', outra: 1 }), {
      ...validas, segredo: '', importar_banco: false,
    });
    assert.equal(ler(t, { endereco: ENDERECO }).admin_email, '', 'o e-mail é opcional');
    assert.equal(ler(t, { ...validas, admin_email: ' ' }).admin_email, '');
    const cheias = { ...validas, endereco: `${ENDERECO}/`, segredo: SEGREDO, importar_banco: true };
    assert.deepEqual(ler(t, cheias), cheias);
  });

  test('ausentes ou ilegíveis não mostram o conteúdo', (t) => {
    const mensagem = { message: 'Não foi possível ler as opções do app. Salve a Configuração e inicie de novo.' };
    assert.throws(() => lerOpcoes(join(pastaTemporaria(t).raiz, 'nao-existe.json')), mensagem);
    assert.throws(() => ler(t, `{"segredo": ${SEGREDO}`), mensagem);
    assert.throws(() => ler(t, JSON.stringify({ ...validas, x: 'x'.repeat(65 * 1024) })), mensagem);
  });

  test('os erros saem juntos', (t) => {
    assert.throws(() => ler(t, { admin_email: 'x', endereco: 'x', segredo: 'curto' }), {
      message: [
        'Opção "E-mail do administrador": informe um e-mail válido, ou deixe vazio.',
        'Opção "Endereço de acesso": use http:// com o IP do Home Assistant na rede interna e a porta, como http://192.168.0.10:3000.',
        'Opção "Segredo": use 32 caracteres ou mais, ou deixe vazio.',
      ].join('\n'),
    });
    assert.throws(() => ler(t, {}), /^Error: Opção "Endereço de acesso"[^\n]*$/);
  });

  test('o endereço só aceita http em IP da rede interna, sem mais nada', (t) => {
    const ruins = [
      'http://192.168.0.10',
      'https://192.168.0.10:3000', 'http://homeassistant.local:3000', 'http://8.8.8.8:3000', 'http://127.0.0.1:3000',
      `${ENDERECO}/tela`, `${ENDERECO}/?a=1`, `${ENDERECO}/#a`, 'http://pessoa:senha@192.168.0.10:3000', '',
    ];
    for (const endereco of ruins) assert.throws(() => ler(t, { ...validas, endereco }), /Endereço de acesso/, endereco);
  });
});

describe('segredo', () => {
  test('opção, arquivo e segredo novo, sem aparecer no Registro', (t) => {
    const pasta = pastaTemporaria(t).raiz;
    const r = registro(t);
    const guardado = () => readFileSync(join(pasta, 'segredo'), 'utf8');

    const criado = resolverSegredo(pasta, '');
    assert.equal(criado.length, 64);
    assert.equal(guardado(), criado);
    assert.equal(resolverSegredo(pasta, ''), criado, 'reiniciar mantém');
    assert.equal(resolverSegredo(pasta, criado), criado, 'opção igual');
    assert.deepEqual(r.linhas, []);

    assert.equal(resolverSegredo(pasta, SEGREDO), SEGREDO);
    assert.equal(guardado(), SEGREDO);
    assert.deepEqual(r.linhas, ['O segredo mudou: todos precisam entrar de novo.']);
    assert.equal(resolverSegredo(pasta, ''), SEGREDO, 'apagar a opção não muda nada');
    assert.deepEqual(readdirSync(pasta), ['segredo']);
    assert.ok(!r.texto().includes(criado) && !r.texto().includes(SEGREDO));

    writeFileSync(join(pasta, 'segredo'), '');
    assert.throws(() => resolverSegredo(pasta, ''), /danificado/);
  });

  test('a opção preenchida no primeiro início é guardada sem aviso', (t) => {
    const pasta = pastaTemporaria(t).raiz;
    const r = registro(t);
    assert.equal(resolverSegredo(pasta, SEGREDO), SEGREDO);
    assert.equal(readFileSync(join(pasta, 'segredo'), 'utf8'), SEGREDO);
    assert.deepEqual(r.linhas, []);
  });

  test('conta os dados da Bambu que outro segredo não abre', (t) => {
    const { raiz, fecharAntes } = pastaTemporaria(t);
    const db = abrirBanco(join(raiz, 'teste.sqlite'));
    fecharAntes(db);
    assert.equal(contarSegredosIlegiveis(db, SEGREDO), 0);
    db.prepare('INSERT INTO conexao_impressora (impressora_id, local_codigo, nuvem_acesso) VALUES (1, ?, ?)').run(
      cifrar(SEGREDO, 1, 'codigo', '12345678'), cifrar(SEGREDO, 1, 'acesso', 'acesso-de-teste'),
    );
    assert.equal(contarSegredosIlegiveis(db, SEGREDO), 0);
    assert.equal(contarSegredosIlegiveis(db, 'y'.repeat(40)), 2);
    db.exec("UPDATE conexao_impressora SET nuvem_acesso = ''");
    assert.equal(contarSegredosIlegiveis(db, 'y'.repeat(40)), 1);
  });
});

describe('importação do banco', () => {
  /** Banco como o do computador do dono, com a cópia feita pelo Admin na pasta de importação. */
  async function preparar(t: TestContext) {
    const { raiz, criar } = pastaTemporaria(t);
    const [antigo, dados, importar] = [criar('antigo'), criar('dados'), criar('importar')];
    const cfg = configDe(join(antigo, 'teste.sqlite'));
    const db = abrirBanco(cfg.banco);
    await criarAuth(cfg, db);
    garantirAdmin(db, ADMIN);
    const hoje = new Date().toISOString();
    db.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)').run('u', 'Pessoa', ADMIN, hoje, hoje);
    db.prepare('INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('a', 'u', 'credential', 'u', 'senha-embaralhada', hoje, hoje);
    db.exec(`INSERT INTO local (tipo, identificacao) VALUES ('gaveta', 'G1');
      INSERT INTO filamento (material, cor, loja, preco_centavos, data_compra, quantidade_g, local_id, criado_em)
        VALUES ('PLA', 'Azul', 'Loja', 9000, '2026-01-01', 1000, 1, 'x');
      INSERT INTO movimentacao (filamento_id, tipo, delta_g, usuario_nome, usuario_email, criado_em)
        VALUES (1, 'compra', 1000, 'T', '${ADMIN}', 'x'), (1, 'consumo', -250, 'T', '${ADMIN}', 'x');
      INSERT INTO peca (nome) VALUES ('Suporte')`);
    db.prepare("INSERT INTO peca_stl (peca_id, arquivo, conteudo) VALUES (1, 'suporte.stl', ?)").run(Buffer.from('solid teste'));
    const autor = { nome: 'Teste', email: ADMIN };
    await salvarCopia(db, autor, DadosCopia.parse({ destino: 'local', pasta: importar, frequencia: 'manual', manter: 5 }));
    await copiarAgora(db, autor);
    db.close();
    const [nome] = readdirSync(importar);
    const origem = join(importar, nome!);
    return {
      raiz, dados, importar, origem, nome: nome!, antigo: cfg.banco, r: registro(t),
      banco: join(dados, NOME_BANCO),
      rodar: (esperar = false) => importarBanco(dados, importar, esperar),
      alterar(sql: string) {
        const c = new DatabaseSync(origem, { enableForeignKeyConstraints: false });
        c.exec(sql);
        c.close();
      },
    };
  }
  const linhas = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map((l) => ({ ...l }));

  test('traz contas, histórico, saldos e arquivos 3D, sem sessões, links nem destino da cópia', async (t) => {
    const a = await preparar(t);
    // Uma sessão e um link que tenham vindo na cópia também não podem valer aqui.
    a.alterar(`INSERT INTO session (id, expiresAt, token, createdAt, updatedAt, userId) VALUES ('s', 'x', 'x', 'x', 'x', 'u');
      INSERT INTO link_acesso VALUES ('${ADMIN}', 'x', '2999-01-01')`);
    writeFileSync(join(a.dados, 'importacao.sqlite'), 'resto');
    writeFileSync(join(a.dados, 'importacao.sqlite-wal'), 'resto');
    await a.rodar();

    assert.deepEqual(readdirSync(a.dados), [NOME_BANCO]);
    assert.deepEqual(readdirSync(a.importar), [`${a.nome}.importado`]);
    const [antes, depois] = [new DatabaseSync(a.antigo), new DatabaseSync(a.banco)];
    for (const tabela of ['movimentacao', 'filamento', 'local', 'user', 'account', 'autorizado', 'peca', 'peca_stl', 'impressora']) {
      assert.deepEqual(linhas(depois, `SELECT * FROM ${tabela}`), linhas(antes, `SELECT * FROM ${tabela}`), tabela);
    }
    for (const tabela of ['session', 'verification', 'link_acesso', 'copia']) assert.deepEqual(linhas(depois, `SELECT * FROM ${tabela}`), [], tabela);
    assert.deepEqual(linhas(depois, 'SELECT usuario_email AS quem, acao FROM auditoria ORDER BY id DESC LIMIT 1'), [
      { quem: 'Home Assistant', acao: 'Importou o banco' },
    ]);
    antes.close();
    depois.close();
    assert.deepEqual(a.r.linhas, ['Banco importado: 1 rolos, 2 movimentações, 1 peças, 1 acessos, 1 de administrador, e saldo total de 750 g.']);
  });

  test('de outra instalação do Home Assistant: a ligação das contas fica, sem acesso até a lista ser lida', async (t) => {
    const a = await preparar(t);
    a.alterar(`INSERT INTO usuario_ha VALUES ('dona', '${ADMIN}', 'Dona', 'dona', 1);
      INSERT INTO autorizado (email, papel, criado_em) VALUES ('chefe@ha.invalid', 'admin', 'x');
      INSERT INTO usuario_ha VALUES ('chefe', 'chefe@ha.invalid', 'Chefe', 'chefe', 1)`);
    await a.rodar();
    const db = abrirBanco(a.banco);
    assert.equal(usuarioPorId(db, 'dona'), undefined);
    assert.equal(adminAnterior(db), '', 'com dois administradores do Home Assistant, o e-mail não é pedido');
    const pessoa = (id: string) => ({ id, nome: id, login: id, papel: 'admin' as const, dono: id === 'dona' });
    await gravarUsuarios(db, [pessoa('dona'), pessoa('chefe')], '');
    assert.deepEqual([usuarioPorId(db, 'dona')?.email, usuarioPorId(db, 'chefe')?.email], [ADMIN, 'chefe@ha.invalid']);
    assert.deepEqual(linhas(db, 'SELECT email FROM autorizado ORDER BY email'), [{ email: ADMIN }, { email: 'chefe@ha.invalid' }]);
    db.close();
  });

  test('gatilhos estranhos ou enfraquecidos não sobrevivem', async (t) => {
    const a = await preparar(t);
    a.alterar(`CREATE TRIGGER "volta ""admin""" AFTER DELETE ON autorizado
        BEGIN INSERT INTO autorizado (email, papel, criado_em) VALUES ('intruso@exemplo.test', 'admin', 'x'); END;
      DROP TRIGGER movimentacao_sem_exclusao;
      CREATE TRIGGER movimentacao_sem_exclusao BEFORE DELETE ON movimentacao BEGIN SELECT 1; END`);
    await a.rodar();
    const novo = join(a.raiz, 'novo.sqlite');
    abrirBanco(novo).close();
    const [importado, limpo] = [new DatabaseSync(a.banco), new DatabaseSync(novo)];
    const gatilhos = "SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' ORDER BY name";
    const [obtidos, oficiais] = [linhas(importado, gatilhos), linhas(limpo, gatilhos)];
    importado.exec('DELETE FROM autorizado');
    const acessos = linhas(importado, 'SELECT * FROM autorizado');
    importado.close();
    limpo.close();
    assert.ok(oficiais.length > 0);
    assert.deepEqual(obtidos, oficiais);
    assert.deepEqual(acessos, []);
  });

  test('com um banco, nada muda', async (t) => {
    const a = await preparar(t);
    writeFileSync(a.banco, 'banco em uso');
    await a.rodar();
    assert.deepEqual(a.r.linhas, ['Já existe um banco: a importação foi ignorada e nada mudou.']);
    assert.equal(readFileSync(a.banco, 'utf8'), 'banco em uso');
    assert.deepEqual(readdirSync(a.dados), [NOME_BANCO]);
    assert.deepEqual(readdirSync(a.importar), [a.nome]);

    rmSync(a.origem);
    a.r.limpar();
    await a.rodar();
    assert.deepEqual(a.r.linhas, [], 'sem arquivo e sem a opção, não há aviso');
    await a.rodar(true);
    assert.equal(a.r.linhas.length, 1);
  });

  test('sem arquivo, começa vazio ou espera; restos de um banco perdido param o início', async (t) => {
    const a = await preparar(t);
    writeFileSync(`${a.banco}-wal`, 'x');
    await assert.rejects(a.rodar(), /há restos dele em \/data/);
    rmSync(`${a.banco}-wal`);
    rmSync(a.origem);
    await a.rodar();
    await assert.rejects(a.rodar(true), /Coloque a cópia do banco na pasta importar/);
    assert.deepEqual(readdirSync(a.dados), []);
  });

  const recusas: [string, RegExp, (a: Awaited<ReturnType<typeof preparar>>) => void][] = [
    ['texto qualquer', /não é uma cópia válida.*não é um banco de dados/, (a) => writeFileSync(a.origem, 'texto qualquer')],
    ['arquivo truncado', /não é uma cópia válida/, (a) => writeFileSync(a.origem, readFileSync(a.origem).subarray(0, 20_000))],
    ['banco em WAL', /é o banco em uso/, (a) => a.alterar('PRAGMA journal_mode = WAL')],
    ['arquivo -wal ao lado', /é o banco em uso/, (a) => writeFileSync(`${a.origem}-wal`, '')],
    ['sem uma tabela', /falta a tabela configuracao/, (a) => a.alterar('DROP TABLE configuracao')],
    ['registro sem vínculo', /registros sem vínculo/, (a) => a.alterar('UPDATE filamento SET local_id = 99')],
    [
      'saldo negativo', /saldo negativo/,
      (a) => a.alterar(`INSERT INTO movimentacao (filamento_id, tipo, delta_g, usuario_nome, usuario_email, criado_em) VALUES (1, 'consumo', -900, 'T', 'x', 'x')`),
    ],
    ['visão', /itens que não são do sistema/, (a) => a.alterar('CREATE VIEW estranha AS SELECT * FROM user')],
    ['tabela virtual', /itens que não são do sistema/, (a) => a.alterar('CREATE VIRTUAL TABLE estranha USING fts5(texto)')],
    ['dois arquivos', /Deixe só um arquivo/, (a) => writeFileSync(join(a.importar, 'outro.sqlite'), 'x')],
  ];
  for (const [nome, erro, estragar] of recusas) {
    test(`recusa ${nome} sem deixar banco nem temporário`, async (t) => {
      const a = await preparar(t);
      estragar(a);
      const antes = readdirSync(a.importar);
      await assert.rejects(a.rodar(), erro);
      assert.deepEqual(readdirSync(a.dados), []);
      assert.deepEqual(readdirSync(a.importar), antes);
    });
  }
});

describe('servidor no Home Assistant', () => {
  test('a rede do Supervisor e o próprio endereço não servem como impressora', () => {
    const proprios = enderecosDoHa(ENDERECO);
    for (const ip of ['192.168.0.10', '172.30.32.0', '172.30.32.2', '172.30.33.255']) assert.equal(ipAceito(ip, proprios), false, ip);
    for (const ip of ['192.168.0.11', '172.30.31.255', '172.30.34.0']) assert.equal(ipAceito(ip, proprios), true, ip);
    // No computador, nada muda.
    assert.equal(ipAceito('172.30.32.2', ['192.168.0.10']), true);
  });

  async function preparar(t: TestContext, noHa: boolean) {
    const { raiz, fecharAntes } = pastaTemporaria(t);
    const cfg = { ...configDe(join(raiz, 'teste.sqlite')), homeAssistant: noHa ? { pastaCopias: raiz, portaPainel: 8099 } : null };
    const db = abrirBanco(cfg.banco);
    fecharAntes(db);
    const auth = await criarAuth(cfg, db);
    return criarApp(cfg, db, auth);
  }
  const OUTRO = 'http://homeassistant.local:3000';

  test('outro nome leva ao endereço configurado, menos em /api', async (t) => {
    const app = await preparar(t, true);
    for (const method of ['GET', 'HEAD']) {
      const r = await app.request(`${OUTRO}/qualquer?a=1`, { method });
      assert.equal(r.status, 302, method);
      assert.equal(r.headers.get('location'), `${ENDERECO}/`);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }
    assert.equal((await app.request(`${OUTRO}/api/saude`)).status, 200);
    assert.equal((await app.request(`${OUTRO}/api/eu`)).status, 401);
    assert.notEqual((await app.request(`${ENDERECO}/`)).status, 302);
    assert.notEqual((await app.request(`${OUTRO}/`, { method: 'POST' })).status, 302);
  });

  test('fora dele, nenhum nome é redirecionado', async (t) => {
    const app = await preparar(t, false);
    assert.notEqual((await app.request(`${OUTRO}/`)).status, 302);
  });

  test('um X-Forwarded-For forjado não aumenta o limite de tentativas', async (t) => {
    const app = await preparar(t, true);
    const tentar = (i: number) =>
      app.request(`${ENDERECO}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { origin: ENDERECO, 'content-type': 'application/json', 'x-forwarded-for': `10.9.0.${i}` },
        body: JSON.stringify({ email: 'alguem', password: 'errada-errada' }),
      });
    for (let i = 1; i <= 5; i++) assert.equal((await tentar(i)).status, 401);
    assert.equal((await tentar(6)).status, 429);
  });
});
