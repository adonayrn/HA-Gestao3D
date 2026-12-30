# Gestão 3D

Controle de filamentos de impressora 3D: estoque, locais, histórico e custo de impressão. Leia `Decisoes.md` antes de propor mudanças.

## Pastas
- `servidor/`: API (Hono), login (Better Auth) e banco (SQLite nativo do Node). Roda TypeScript direto, sem build.
- `tela/`: React com Vite. `compartilhado/`: cálculo de custo, formato das respostas e regras usadas dos dois lados.
- `testes/`: testes com banco temporário.
- `dados/` e `.env`: nunca ler, mostrar nem versionar.

## Regras
- Saldo é a soma das movimentações e nunca fica negativo. Só `lancar()` grava no histórico.
- Movimentação não é editada nem apagada: é estornada.
- Pesos em gramas inteiros e valores em centavos inteiros.
- Toda rota valida a entrada com Zod e confere a permissão no servidor.
- Gravações de estoque e acesso usam `transacao()`, com função síncrona.
- Telas funcionam a partir de 320 px.
- O formato das respostas da API fica em `compartilhado/respostas.ts`, usado no servidor e nas telas.

## Agentes
Ordem de trabalho: `gerente` (tarefas e aceite) → `arquiteto` (se mudar banco, API ou estrutura) → `desenvolvedor` → `testador` → `seguranca` → `gerente` (conferência final). Mudança pequena pode ir direto ao `desenvolvedor` e ao `testador`. Falha crítica ou alta de segurança bloqueia a entrega.

## Verificação
`npm run verificar` roda lint, tipos, testes e build.
