import { describe, expect, it } from 'vitest';

import {
  dentroDoExpediente,
  janelaDaLara,
  textoDaJanelaDaLara,
} from './expediente.js';

/**
 * A janela da Lara, pedida pelo Thiago em 21/12/2026: segunda a sexta das 18h
 * às 22h, sábado das 8h às 12h, nunca no domingo, nunca em feriado.
 *
 * ⛔ Os horários são LOCAIS (Teresina, UTC-3 e sem horário de verão). Os casos
 * montam `Date.UTC(..., h + 3)` de propósito, em vez de `new Date(2026,11,21,18)`
 * — este último usa o fuso de QUEM RODA o teste, e na VM (UTC) daria 15h local,
 * fora da janela. Um teste assim passaria no Mac e falharia no servidor, ou
 * pior: passaria nos dois medindo coisas diferentes.
 */
const emTeresina = (dia: number, hora: number, minuto = 0) =>
  new Date(Date.UTC(2026, 11, dia, hora + 3, minuto));

describe('a janela da Lara', () => {
  it('segunda a sexta: 18h às 22h', () => {
    for (const dia of [21, 22, 23, 24]) {
      const abertas = [...Array(24).keys()].filter((h) =>
        janelaDaLara(emTeresina(dia, h)),
      );
      expect(abertas, `dia ${dia}`).toEqual([18, 19, 20, 21]);
    }
  });

  it('sábado: 8h às 12h', () => {
    const abertas = [...Array(24).keys()].filter((h) =>
      janelaDaLara(emTeresina(26, h)),
    );
    expect(abertas).toEqual([8, 9, 10, 11]);
  });

  it('domingo: nunca', () => {
    for (let h = 0; h < 24; h++)
      expect(janelaDaLara(emTeresina(27, h)), `${h}h`).toBe(false);
  });

  // ⛔ 25/12/2026 é SEXTA. Sem a checagem de feriado ela cairia na regra de
  // segunda-a-sexta e a Lara atenderia no Natal, prometendo recepção no dia 26.
  it('feriado: nunca, nem em dia de semana', () => {
    for (let h = 0; h < 24; h++)
      expect(janelaDaLara(emTeresina(25, h)), `Natal ${h}h`).toBe(false);
  });

  // O fim é EXCLUSIVO, igual ao `FIM` do expediente humano: às 22:00 em ponto
  // já está fechado. Começar uma conversa no minuto do fecho deixaria alguém
  // esperando resposta que não vem.
  it('as bordas fecham no minuto do fim', () => {
    expect(janelaDaLara(emTeresina(21, 17, 59))).toBe(false);
    expect(janelaDaLara(emTeresina(21, 18, 0))).toBe(true);
    expect(janelaDaLara(emTeresina(21, 21, 59))).toBe(true);
    expect(janelaDaLara(emTeresina(21, 22, 0))).toBe(false);
    expect(janelaDaLara(emTeresina(26, 7, 59))).toBe(false);
    expect(janelaDaLara(emTeresina(26, 8, 0))).toBe(true);
    expect(janelaDaLara(emTeresina(26, 11, 59))).toBe(true);
    expect(janelaDaLara(emTeresina(26, 12, 0))).toBe(false);
  });

  /**
   * ⛔ O QUE MOTIVOU A MUDANÇA, fixado como teste porque é o erro que a janela
   * existe para não repetir.
   *
   * A trava antiga era `!dentroDoExpediente()`. Como o expediente humano é
   * seg-sex 7h30-18h30, o complemento dele são 113 horas por semana: toda
   * madrugada, o domingo inteiro, o sábado inteiro. A Lara atendia em todas.
   * O inverso de uma janela não é uma janela — é tudo o que sobra.
   */
  it('não é o complemento do expediente: 24h/semana, não 113h', () => {
    let naJanela = 0;
    let foraDoExpediente = 0;
    // A semana de 21 a 27/12 tem o Natal numa sexta; use 14 a 20/12, limpa.
    for (let dia = 14; dia <= 20; dia++)
      for (let h = 0; h < 24; h++) {
        const t = emTeresina(dia, h);
        if (janelaDaLara(t)) naJanela++;
        if (!dentroDoExpediente(t)) foraDoExpediente++;
      }
    expect(naJanela).toBe(24);
    // 168h na semana menos 55h de expediente (11h x 5 dias) = 113h.
    expect(foraDoExpediente).toBe(113);
  });

  it('o texto descreve a janela que o código aplica', () => {
    expect(textoDaJanelaDaLara()).toBe(
      'de segunda a sexta das 18h às 22h, e aos sábados das 8h às 12h',
    );
  });
});
