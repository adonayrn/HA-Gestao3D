import { abaixoDoMinimo, porcentagemRestante } from '../compartilhado/calculo.ts';
import type { Filamento } from './api.ts';
import { tomDaCor } from './CamposCorMarca.tsx';

interface Props {
  filamento: Filamento;
  /** Saldo menos o que a impressora já somou. */
  restaG: number;
  minimoG: number;
}

/** Preto ou branco, o que tiver mais contraste com a cor. Sem cor conhecida, segue o texto da tela. */
function tintaSobre(cor: string) {
  if (!/^#[0-9a-f]{6}$/i.test(cor)) return 'var(--texto)';
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(cor.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#000000' : '#ffffff';
}

/** Carretel preenchido com a cor do filamento, a porcentagem no centro e um anel que mostra quanto resta. */
export function Carretel({ filamento: f, restaG, minimoG }: Props) {
  const a = tomDaCor(f.cor, f.corHex) ?? 'var(--linha)';
  const b = f.cor2 && (tomDaCor(f.cor2, f.cor2Hex) ?? 'var(--linha)');
  const parte = porcentagemRestante(restaG, f.quantidadeG);
  const texto = `${restaG > 0 && parte < 1 ? '<1' : Math.floor(parte)}%`;
  return (
    <svg
      className={abaixoDoMinimo(restaG, minimoG) ? 'carretel baixo' : 'carretel'}
      viewBox="0 0 64 64"
      role="img"
      aria-label={`Resta ${texto}`}
    >
      <circle className="trilho" cx="32" cy="32" r="29" />
      <circle className="resta" cx="32" cy="32" r="29" pathLength="100" strokeDasharray={`${parte} 100`} transform="rotate(-90 32 32)" />
      <circle cx="32" cy="32" r="25" fill={a} />
      {b && <path d="M32 7a25 25 0 0 1 0 50z" fill={b} />}
      <circle className="borda" cx="32" cy="32" r="25" />
      {/* No dual color, o número cruza as duas cores: a placa garante a leitura. */}
      {b && <rect className="placa" x="13" y="22.5" width="38" height="19" rx="5" />}
      <text x="32" y="37" textAnchor="middle" fill={b ? 'var(--texto)' : tintaSobre(a)}>
        {texto}
      </text>
    </svg>
  );
}

/** Selo de quem está abaixo do mínimo. */
export function SeloBaixo({ restaG, minimoG }: Omit<Props, 'filamento'>) {
  if (!abaixoDoMinimo(restaG, minimoG)) return null;
  return (
    <span className="selo" title="Abaixo do mínimo">
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 4 2.5 20h19zM12 10v4.5M12 17.2v.1" />
      </svg>
      Baixo
    </span>
  );
}
