import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ O PRÉ-CHECK DO RUNNER NÃO PODE TER CÓPIA DA JANELA.
 *
 * `scripts/testar-lara.py` recusa a passada quando a Lara não atenderia, para
 * não produzir 162 timeouts e um diagnóstico falso. Até 21/12/2026 ele fazia
 * isso com uma cópia em Python da aritmética de horário — e o docstring dizia,
 * com todas as letras, que lia "os MESMOS nomes que src/expediente.ts, para não
 * criar uma segunda fonte de verdade".
 *
 * Era uma segunda fonte de verdade, e divergiu. Quando a Lara virou noturna
 * (10/12) e depois ganhou janela própria (21/12), a cópia continuou medindo o
 * expediente HUMANO, que é quase o inverso:
 *
 *     10:00  pré-check "pode rodar"  | host: Lara MUDA
 *     19:00  pré-check "RECUSA"      | host: Lara ATENDE
 *
 * Liberava a passada quando ela mediria silêncio, e a recusava na única hora em
 * que funcionaria.
 *
 * ⚠️ Teste de LEITURA do fonte, não de comportamento, e de propósito: um teste
 * de comportamento precisaria do relógio na janela para provar algo, e passaria
 * verde por acidente nas outras 20 horas do dia.
 */
const RUNNER = fs.readFileSync(
  path.join(process.cwd(), 'scripts/testar-lara.py'),
  'utf-8',
);

const preCheck = (): string => {
  const i = RUNNER.indexOf('def fora_do_expediente():');
  expect(i, 'função do pré-check não encontrada').toBeGreaterThan(-1);
  return RUNNER.slice(i, RUNNER.indexOf('\ndef ', i + 10));
};

/**
 * ⚠️ Só o CÓDIGO, sem os comentários. A primeira versão varria o arquivo inteiro
 * e a asserção `not.toMatch(/janelaDaLara\s*\?/)` falhou contra o próprio
 * docstring, que CITA o `e.janelaDaLara ? ... : null` antigo para explicar por
 * que ele saiu. Teste que proíbe citar o erro obriga a apagar a explicação — e
 * eu já tinha caído nessa neste repo.
 */
const JANELA_MJS = fs
  .readFileSync(path.join(process.cwd(), 'scripts/janela.mjs'), 'utf-8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('o pré-check da passada', () => {
  /**
   * ⚠️ O programa deixou de ser string literal dentro do Python em 21/12/2026.
   * Embutido, ele era invisível para o tsc, o eslint e o grep, e um `?.` de
   * defesa (`e.janelaDaLara ? ... : null`) fazia um rename virar "janela não
   * informada" — diagnóstico enganoso, que é o modo de falha que o pré-check
   * existe para evitar. Como arquivo, o import é NOMEADO e explode.
   */
  it('pergunta ao host em vez de recalcular', () => {
    expect(preCheck()).toContain('scripts/janela.mjs');
    expect(JANELA_MJS).toContain("from '../dist/expediente.js'");
    expect(JANELA_MJS).toMatch(/import \{[^}]*janelaDaLara[^}]*\}/s);
    // ⛔ Sem `?.` nem `typeof`: a graça do import nomeado é quebrar alto.
    expect(JANELA_MJS).not.toMatch(/janelaDaLara\s*\?/);
  });

  // ⛔ Os nomes da cópia antiga. Se voltarem, voltou a segunda fonte de verdade.
  it('não recalcula a janela em Python', () => {
    const f = preCheck();
    for (const copia of [
      'EXPEDIENTE_INICIO',
      'EXPEDIENTE_FIM',
      'EXPEDIENTE_TZ',
      'ZoneInfo',
    ])
      expect(f.includes(copia), `${copia} voltou ao pré-check`).toBe(false);
  });

  // ⚠️ Falha fechado: sem o dist, com node quebrado ou com saída inesperada, a
  // passada BARRA. Liberar no escuro traz de volta o timeout sem explicação.
  it('falha fechado quando não consegue perguntar', () => {
    const f = preCheck();
    expect(f).toMatch(/except Exception/);
    // Os dois caminhos de erro devolvem explicação (truthy = barra), e só o
    // `janela is True` devolve None (= pode rodar).
    expect(f).toContain('dados.get("janela") is True');
    expect(f).toContain('return None');
  });
});
