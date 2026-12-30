// Troca no .env o endereço em que o sistema atende:
//   npm run rede -- 192.168.0.10   atende a rede interna, por HTTP
//   npm run rede -- desligar       volta a atender só este computador
import { readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { ehIpInterno } from '../compartilhado/rede.ts';

const pedido = process.argv[2]?.trim() ?? '';
const desligar = pedido === 'desligar';
const meus = Object.values(networkInterfaces())
  .flatMap((i) => (i ?? []).map((e) => e.address))
  .filter(ehIpInterno);

if (!desligar && !meus.includes(pedido)) {
  console.error(`Informe um IP deste computador na rede interna: npm run rede -- IP\nEncontrados: ${meus.join(', ') || 'nenhum'}`);
  process.exit(1);
}
const url = `http://${desligar ? 'localhost' : pedido}:${process.env.PORT?.trim() || '3000'}`;
const atual = readFileSync('.env', 'utf8');
const linha = /^[ \t]*APP_URL[ \t]*=.*$/m;
const antiga = linha.exec(atual)?.[0];
if (antiga?.includes('https://')) {
  console.error('O sistema já usa um endereço https. Nada foi alterado.');
  process.exit(1);
}
writeFileSync('.env', antiga === undefined ? `${atual.trimEnd()}\nAPP_URL=${url}\n` : atual.replace(linha, `APP_URL=${url}`));
console.log(`Endereço trocado para ${url}. Reinicie o sistema para valer.`);
