import { describe, expect, it } from 'vitest';

import {
  IDADE_DE_CATARATA,
  idadeDe,
  nascimentoEm,
  temIdadeDeCatarata,
} from './idade.js';

/**
 * A idade decide se um paciente novo entra na janela de plano da avaliação de
 * catarata (Thiago, 21/12/2026). Errar para MAIS é o erro caro: marca alguém
 * numa vaga a que não tem direito, e quem descobre é a recepção, no balcão, com
 * o paciente na frente. Por isso tudo aqui falha fechado.
 */
// ⚠️ `[ano, mes, dia]` e não `Date`: desde 21/12/2026 a idade é calculada
// contra a data LOCAL da clínica (`dataLocal`), não contra UTC. Teresina é
// UTC-3, então a data UTC vira às 21h locais — dentro da janela da Lara —, e
// um `Date` aqui mediria o fuso de quem roda o teste.
const HOJE = [2026, 12, 21] as const;

describe('a data de nascimento', () => {
  it('lê os formatos que o paciente escreve', () => {
    expect(nascimentoEm('10/05/1971')).toEqual([1971, 5, 10]);
    expect(nascimentoEm('10-05-1971')).toEqual([1971, 5, 10]);
    expect(nascimentoEm('1971-05-10')).toEqual([1971, 5, 10]);
    expect(nascimentoEm('nasci em 1962')).toEqual([1962]);
  });

  // ⛔ "10/05/60" é 1960 ou 2060? Chutar aqui é chutar a idade, e a idade decide
  // a janela de plano.
  it('recusa ano de dois dígitos em vez de adivinhar', () => {
    expect(nascimentoEm('10/05/60')).toBeUndefined();
  });

  it('recusa o que não é data', () => {
    for (const x of ['', '   ', 'não lembro', 'maio', undefined])
      expect(nascimentoEm(x), String(x)).toBeUndefined();
  });
});

describe('a idade em anos', () => {
  // ⚠️ Com data COMPLETA o cálculo é exato: mês e dia entram.
  it('conta o aniversário que ainda não chegou', () => {
    expect(idadeDe('10/05/1971', undefined, HOJE)).toBe(55);
    expect(idadeDe('25/12/1971', undefined, HOJE)).toBe(54);
  });

  // ⚠️ A idade DITA vence o nascimento: quem escreveu "tenho 62" disse a idade.
  it('a idade dita vence a data', () => {
    expect(idadeDe('10/05/1990', '62 anos', HOJE)).toBe(62);
    expect(idadeDe(undefined, '55', HOJE)).toBe(55);
  });

  it('sem nada, não inventa', () => {
    expect(idadeDe(undefined, undefined, HOJE)).toBeUndefined();
    expect(idadeDe('não lembro', 'sei lá', HOJE)).toBeUndefined();
  });
});

describe(`o corte de ${IDADE_DE_CATARATA}+`, () => {
  it('data completa vale pelo número exato', () => {
    expect(temIdadeDeCatarata('10/05/1971', undefined, HOJE)).toBe(true);
    expect(temIdadeDeCatarata('25/12/1971', undefined, HOJE)).toBe(false);
  });

  /**
   * ⛔ SÓ O ANO EXIGE UM ANO DE FOLGA, e esta é a parte que não se adivinha
   * lendo. Quem informou "1971" pode ter 55 ou 54, conforme o aniversário —
   * `ano atual - ano` devolve o limite SUPERIOR. Como errar para mais põe
   * paciente em janela indevida, o ano solto só passa com 56.
   */
  it('só o ano pede folga de um ano', () => {
    expect(temIdadeDeCatarata('1971', undefined, HOJE)).toBe(false);
    expect(temIdadeDeCatarata('1970', undefined, HOJE)).toBe(true);
  });

  it('a idade dita vale direto, sem folga', () => {
    expect(temIdadeDeCatarata(undefined, '55', HOJE)).toBe(true);
    expect(temIdadeDeCatarata(undefined, '54', HOJE)).toBe(false);
  });

  // ⛔ O caso que motiva tudo: ausência NÃO é 55+.
  it('idade desconhecida é FALSE, não é 55+', () => {
    expect(temIdadeDeCatarata(undefined, undefined, HOJE)).toBe(false);
    expect(temIdadeDeCatarata('', '', HOJE)).toBe(false);
    expect(temIdadeDeCatarata('10/05/60', undefined, HOJE)).toBe(false);
  });
});
