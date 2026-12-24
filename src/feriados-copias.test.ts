import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import {
  FERIADOS,
  ULTIMO_ANO_COBERTO,
  ehDiaUtil,
  proximoDiaUtil,
  quandoARecepcaoVolta,
} from './feriados.js';

/**
 * ⛔ TRÊS CÓPIAS DA MESMA TABELA DE FERIADOS, policiadas aqui.
 *
 * Duas em Python, em pastas de grupo diferentes, e uma em TypeScript no host.
 * Não viram uma só porque o container monta apenas `/workspace/group` — é a
 * mesma razão pela qual `cnn.py` e `clinica.py` são copiados por pasta.
 *
 * Em 21/12/2026, quando a terceira cópia nasceu, as duas Python concordavam:
 * 26 datas cada, zero diferença. Mas NADA cobrava isso — o `janela_envio.py` já
 * traz um docstring dizendo que duplicar tabela de feriado é problema conhecido,
 * e mesmo assim a divergência era só questão de tempo. Agora não é mais.
 */
const COPIAS_PYTHON = [
  'groups/whatsapp_marina/scripts/janela_envio.py',
  'groups/whatsapp_atendimento-dra-marina/scripts/lembrete_coletar.py',
] as const;

function tabelaDoPython(rel: string): Set<string> {
  const s = fs.readFileSync(path.join(process.cwd(), rel), 'utf-8');
  const i = s.indexOf('FERIADOS = {');
  expect(i, `${rel}: FERIADOS não encontrado`).toBeGreaterThan(-1);
  const bloco = s.slice(i, s.indexOf('}', i));
  return new Set(
    [...bloco.matchAll(/date\((\d{4}),\s*(\d+),\s*(\d+)\)/g)].map(
      (m) => `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`,
    ),
  );
}

describe('as três tabelas de feriado', () => {
  for (const rel of COPIAS_PYTHON) {
    it(`${rel} bate com a do host`, () => {
      const py = tabelaDoPython(rel);
      expect(py.size, 'tabela vazia: o regex quebrou').toBeGreaterThan(20);
      const soNoPython = [...py].filter((d) => !FERIADOS.has(d)).sort();
      const soNoHost = [...FERIADOS].filter((d) => !py.has(d)).sort();
      expect(soNoPython, `datas só em ${rel}`).toEqual([]);
      expect(soNoHost, `datas só em feriados.ts`).toEqual([]);
    });
  }

  /**
   * ⛔ TABELA DE FERIADO VENCE, e o vencimento é silencioso: passado o último
   * ano coberto, todo dia vira dia útil. A Lara passaria a atender no Natal
   * prometendo recepção no dia 26, e quem lesse o código não veria nada errado
   * — a lista está lá, só não tem o ano.
   *
   * Falha com 60 dias de antecedência para o aviso vir ANTES.
   */
  it('o horizonte ainda não acabou', () => {
    const fim = Date.UTC(ULTIMO_ANO_COBERTO, 11, 31);
    const faltam = (fim - Date.now()) / 86400000;
    expect(
      faltam,
      `a tabela de feriados acaba em 31/12/${ULTIMO_ANO_COBERTO}. ` +
        'Acrescente o ano seguinte nas TRÊS cópias (host + 2 Python).',
    ).toBeGreaterThan(60);
  });
});

describe('o cálculo de dia útil', () => {
  it('fim de semana e feriado não são dia útil', () => {
    expect(ehDiaUtil([2026, 12, 21]), 'segunda comum').toBe(true);
    expect(ehDiaUtil([2026, 12, 19]), 'sábado').toBe(false);
    expect(ehDiaUtil([2026, 12, 20]), 'domingo').toBe(false);
    expect(ehDiaUtil([2026, 12, 25]), 'Natal, numa sexta').toBe(false);
  });

  it('pula o feriado, não só o fim de semana', () => {
    // ⛔ ERA `[2026, 12, 28]`, e a troca é o RECESSO de 24/12/2026 a 03/01/2027.
    //
    // A asserção antiga dizia "de quinta 24 o próximo útil é segunda 28", o que
    // era verdade para um ano sem recesso. Em 23/12/2026 a Lara prometeu a
    // pacientes que "a recepção resolve isso amanhã" na véspera de Natal, e a
    // recepção só voltou dia 4 — o Thiago percebeu, a CnN confirmou ("não há
    // consultório" em 24, 29, 30 e 31/12) e as datas entraram na tabela.
    //
    // Este teste falhando foi o aviso certo na hora certa: mudar a tabela MUDA
    // o que a Lara promete, e tem de ser visto.
    expect(proximoDiaUtil([2026, 12, 24])).toEqual([2027, 1, 4]);
    // 7/9/2026 é segunda: de sexta 4 o próximo útil é terça 8.
    expect(proximoDiaUtil([2026, 9, 4])).toEqual([2026, 9, 8]);
    // Carnaval 2026: segunda 16 e terça 17. De sexta 13, quarta 18.
    expect(proximoDiaUtil([2026, 2, 13])).toEqual([2026, 2, 18]);
  });

  /**
   * As três formas que o Thiago pediu — *"amanhã, ou na segunda, ou no proximo
   * dia útil depois do feriado"* — são o mesmo cálculo visto de ângulos
   * diferentes. Estes casos foram conferidos renderizando, não lendo.
   */
  it('diz a frase certa em cada caso', () => {
    expect(quandoARecepcaoVolta([2026, 12, 21])).toBe('amanhã');
    expect(quandoARecepcaoVolta([2026, 12, 18])).toBe('na segunda');
    expect(quandoARecepcaoVolta([2026, 12, 24])).toBe(
      'na segunda, depois do feriado',
    );
    expect(quandoARecepcaoVolta([2026, 9, 4])).toBe(
      'na terça, depois do feriado',
    );
  });

  // ⛔ Nunca vazio: este texto vai para o slot `{quando_responde}`, e slot vazio
  // já chegou a paciente real ("mande uma mensagem direto para ela: **").
  it('nunca devolve vazio, nem fora do horizonte da tabela', () => {
    for (const d of [
      [2026, 1, 1],
      [2027, 12, 31],
      [2030, 7, 15],
    ] as const)
      expect(
        quandoARecepcaoVolta(d).trim().length,
        d.join('-'),
      ).toBeGreaterThan(3);
  });
});
