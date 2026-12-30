// Cria o link para o administrador principal definir a senha: npm run link-acesso
import { garantirAdmin, gerarLink } from '../servidor/acessos.ts';
import { abrirBanco } from '../servidor/banco.ts';
import { lerConfig } from '../servidor/config.ts';

const cfg = lerConfig();
const db = abrirBanco(cfg.banco);
garantirAdmin(db, cfg.adminEmail);
const { url } = await gerarLink(db, 'terminal do servidor', cfg.appUrl, cfg.adminEmail);
db.close();
console.log(`Abra este link para definir a senha do administrador. Vale por 24 horas e só uma vez:\n\n${url}\n`);
