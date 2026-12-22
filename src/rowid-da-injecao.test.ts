import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A causa raiz de todo `SEM RESPOSTA` da passada, achada em 22/12/2026.
 *
 * O host lê `WHERE rowid > last_rowid`. O `isola_cenario` apaga as mensagens
 * do chat antes de cada cenário, e `messages` tem chave primária composta —
 * logo o rowid é o implícito e o SQLite reaproveita os liberados. A passada
 * reinseria nos mesmos números e o host nunca mais via nenhuma mensagem.
 *
 * Funcionava quando havia tráfego real empurrando o rowid global, e foi isso
 * que me fez atribuir o sintoma a cascata, saturação e pacing durante duas
 * noites. O checador monta um banco de brinquedo e exerce o ciclo real.
 */
describe('injeção da passada', () => {
  it('cai acima do cursor mesmo com rowid liberado pelo DELETE', () => {
    const checker = path.resolve('scripts/checar-rowid-da-injecao.py');
    const saida = execFileSync('python3', [checker], {
      encoding: 'utf-8',
      cwd: path.resolve('.'),
    });
    expect(saida).toContain('OK:');
  }, 30_000);
});
