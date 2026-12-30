import assert from 'node:assert/strict';
import { test } from 'node:test';
import { criarBusca } from '../compartilhado/busca.ts';

test('a busca ignora acentos, maiúsculas e a ordem das palavras', () => {
  const textos = ['PETG Azul nº 2', 'Loja São João', null];
  for (const termo of ['azul petg', 'SAO joao', 'nº 2', 'no 2', ' petg  2 ']) assert.ok(criarBusca(termo)(...textos), termo);
  for (const termo of ['', '   ', 'petg preto', '(']) assert.ok(!criarBusca(termo)(...textos), termo);
});
