import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A passada media a FILA, não o cenário (26/12/2026).
 *
 * `isola_cenario` apagava os arquivos do host e as mensagens do chat e não
 * derrubava o container — então a sessão do agente atravessava todos os
 * cenários, e depois de 100 a thread carregava os 100.
 *
 * Medido com os mesmos 40 cenários, numa fila de 40 em vez de dentro da de 131:
 * 9 melhoraram, 0 pioraram, 31 iguais. Nove a zero não é ruído de modelo.
 *
 * O checador protege sobretudo o NOME do container: o host troca underscore por
 * hífen, e a primeira versão do conserto filtrava pelo nome da pasta. Num teste
 * contra a VM ela matou um container de mentira e deixou o real vivo.
 */
describe('isolamento de sessão da passada', () => {
  it('derruba o container, com o nome que o host usa', () => {
    const checker = path.resolve('scripts/checar-isolamento-de-sessao.py');
    const saida = execFileSync('python3', [checker], {
      encoding: 'utf-8',
      cwd: path.resolve('.'),
    });
    expect(saida).toContain('OK:');
  }, 30_000);
});
