import { describe, expect, it } from 'vitest';

import {
  dentroDoExpediente,
  janelaDaLara,
  textoDaJanelaDaLara,
} from './expediente.js';
import { ehDiaUtil, proximoDiaUtil } from './feriados.js';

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
/**
 * ⛔ A SEMANA MUDOU de dezembro/2026 para 11–17/01/2027, em 24/12/2026.
 *
 * Os casos usavam 21 a 27 de dezembro, e em 24/12 entrou na tabela o RECESSO da
 * clínica (24/12 a 03/01). De uma hora para outra o dia 24 virou não-útil e o
 * sábado 26 também: dois casos quebraram por estarem ancorados em datas que
 * viraram feriado por decisão da clínica, não por defeito do código.
 *
 * A semana de 11 a 17/01/2027 é segunda a domingo sem feriado nem recesso. Mas
 * a lição é a de sempre: fixture ancorado em data real envelhece. Se esta
 * semana também virar recesso algum dia, o teste quebra de novo — e aí é para
 * mover outra vez, não para relaxar a asserção.
 */
const emTeresina = (dia: number, hora: number, minuto = 0) =>
  new Date(Date.UTC(2027, 0, dia, hora + 3, minuto));

describe('a janela da Lara', () => {
  it('segunda a sexta: 18h às 22h', () => {
    for (const dia of [11, 12, 13, 14]) {
      const abertas = [...Array(24).keys()].filter((h) =>
        janelaDaLara(emTeresina(dia, h)),
      );
      expect(abertas, `dia ${dia}`).toEqual([18, 19, 20, 21]);
    }
  });

  it('sábado: 8h às 12h', () => {
    const abertas = [...Array(24).keys()].filter((h) =>
      janelaDaLara(emTeresina(16, h)),
    );
    expect(abertas).toEqual([8, 9, 10, 11]);
  });

  it('domingo: nunca', () => {
    for (let h = 0; h < 24; h++)
      expect(janelaDaLara(emTeresina(17, h)), `${h}h`).toBe(false);
  });

  // ⛔ 25/12/2026 é SEXTA. Sem a checagem de feriado ela cairia na regra de
  // segunda-a-sexta e a Lara atenderia no Natal, prometendo recepção no dia 26.
  it('feriado: nunca, nem em dia de semana', () => {
    for (let h = 0; h < 24; h++)
      expect(janelaDaLara(emTeresina(1, h)), `Ano Novo ${h}h`).toBe(false);
  });

  // O fim é EXCLUSIVO, igual ao `FIM` do expediente humano: às 22:00 em ponto
  // já está fechado. Começar uma conversa no minuto do fecho deixaria alguém
  // esperando resposta que não vem.
  it('as bordas fecham no minuto do fim', () => {
    expect(janelaDaLara(emTeresina(11, 17, 59))).toBe(false);
    expect(janelaDaLara(emTeresina(11, 18, 0))).toBe(true);
    expect(janelaDaLara(emTeresina(11, 21, 59))).toBe(true);
    expect(janelaDaLara(emTeresina(11, 22, 0))).toBe(false);
    expect(janelaDaLara(emTeresina(16, 7, 59))).toBe(false);
    expect(janelaDaLara(emTeresina(16, 8, 0))).toBe(true);
    expect(janelaDaLara(emTeresina(16, 11, 59))).toBe(true);
    expect(janelaDaLara(emTeresina(16, 12, 0))).toBe(false);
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

// ---------------------------------------------------------------------------
// ⛔ FERIADO FECHA, RECESSO NÃO (24/12/2026).
//
// O recesso de fim de ano entrou em `FERIADOS` porque é dia NÃO ÚTIL — a
// recepção não volta amanhã, volta dia 4. Mas isso desligou a Lara por 11 dias,
// e o Thiago queria justamente SIMULAR nessa janela, antes da observação de
// janeiro e da produção em fevereiro. O recesso teria comido o período inteiro.
//
// Então as duas perguntas se separaram: `ehDiaUtil` conta o recesso,
// `janelaDaLara` não.
// ---------------------------------------------------------------------------
describe('recesso não fecha a janela, feriado fecha', () => {
  const as19h = (ano: number, mes: number, dia: number) =>
    new Date(Date.UTC(ano, mes - 1, dia, 22)); // 19h em Teresina

  it('no recesso a Lara ATENDE, mas o dia não é útil', () => {
    for (const [m, d] of [
      [12, 24],
      [12, 28],
      [12, 30],
      [1, 3],
    ] as const) {
      const ano = m === 12 ? 2026 : 2027;
      // 03/01/2027 é domingo: a janela fecha por ser domingo, não por recesso.
      if (!(m === 1 && d === 3)) {
        expect(janelaDaLara(as19h(ano, m, d)), `${d}/${m} janela`).toBe(true);
      }
      expect(ehDiaUtil([ano, m, d]), `${d}/${m} dia útil`).toBe(false);
    }
  });

  it('em feriado de verdade a Lara CALA', () => {
    expect(janelaDaLara(as19h(2026, 12, 25)), 'Natal').toBe(false);
    expect(janelaDaLara(as19h(2027, 1, 1)), 'Ano Novo').toBe(false);
  });

  it('e a recepção volta no dia certo, apesar da janela aberta', () => {
    // A Lara atende em 24/12 e, se precisar escalar, promete o dia 4 — não o 25.
    expect(proximoDiaUtil([2026, 12, 24])).toEqual([2027, 1, 4]);
  });
});
