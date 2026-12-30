import { lerConfig } from './config.ts';
import { iniciar } from './iniciar.ts';

try {
  await iniciar(lerConfig());
} catch (erro) {
  console.error(erro instanceof Error ? erro.message : erro);
  process.exit(1);
}
