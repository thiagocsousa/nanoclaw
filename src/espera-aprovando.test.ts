import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ O laço de espera do `testar-lara.py`, exercido de verdade.
 *
 * Em 22/12/2026 um lote de 12 cenários deu 14 falhas duras e nenhuma era da
 * Lara: a aprovação desistia aos 60 s, o turno custava 70 a 170 s, e a espera
 * seguinte queimava 240 s por um texto que a desistência havia impedido de
 * sair. Eu li aquilo como erro de conteúdo e disse isso ao Thiago antes de
 * medir.
 *
 * O checador roda com relógio e banco falsos, então custa milissegundos e
 * nenhum token — mas exerce o laço REAL, importado do runner. Reler o código
 * não teria achado o defeito; ele só aparece quando o pendente nasce tarde.
 */
describe('espera do runner da Lara', () => {
  // ⚠️ Teto explícito: roda Python de verdade, e o padrão de 5.000 ms do
  // vitest já derrubou dois testes deste tipo sob a carga da suíte cheia.
  it('aprova pendente tardio e não confunde a cobrança com resposta', () => {
    const checker = path.resolve('scripts/checar-espera-aprovando.py');
    const saida = execFileSync('python3', [checker], {
      encoding: 'utf-8',
      cwd: path.resolve('.'),
    });
    expect(saida).toContain('OK:');
    expect(saida).toMatch(/aprovações\s*:\s*\['X4M6'\]/);
  }, 30_000);
});
