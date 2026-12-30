// Cria o .env a partir do exemplo, com um segredo aleatório: npm run configurar -- voce@exemplo.com
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';

const email = z.email().safeParse(process.argv[2]?.trim().toLowerCase());
if (!email.success) {
  console.error('Informe o e-mail do administrador: npm run configurar -- voce@exemplo.com');
  process.exit(1);
}
const conteudo = readFileSync('.env.example', 'utf8')
  .replace(/^BETTER_AUTH_SECRET=.*$/m, () => `BETTER_AUTH_SECRET=${randomBytes(48).toString('base64url')}`)
  .replace(/^ADMIN_EMAIL=.*$/m, () => `ADMIN_EMAIL=${email.data}`);
try {
  // "wx" falha se o arquivo existir: nunca sobrescreve uma configuração pronta.
  writeFileSync('.env', conteudo, { flag: 'wx', mode: 0o600 });
  console.log('Arquivo .env criado. Próximo passo: npm run link-acesso');
} catch (erro) {
  if ((erro as NodeJS.ErrnoException).code !== 'EEXIST') throw erro;
  console.error('O arquivo .env já existe e não foi alterado.');
  process.exit(1);
}
