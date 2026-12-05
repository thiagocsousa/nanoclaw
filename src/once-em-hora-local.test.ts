import { describe, expect, it } from 'vitest';

import { parseNaiveInZone } from './timezone.js';

/**
 * ⛔ O bug que este arquivo existe para travar, medido em 05/12/2026.
 *
 * O contrato das tasks `once` é hora LOCAL — está escrito na ferramenta de
 * agendamento: `once: local timestamp like "2026-02-01T15:30:00" (no Z
 * suffix!)`. O host fazia `new Date(valor)`, que para data-hora sem designador
 * de fuso usa o fuso DO PROCESSO. Na VM, `TZ` não está no environ do node (só
 * no `.env`, de onde sai o `TIMEZONE` do cron), então o V8 usava UTC.
 *
 * Efeito: todo envio escalonado nascia 3h no passado e a fila inteira saía numa
 * varredura. Os lembretes de 04/12 agendados 15:01 / 15:04 / 15:07 / 15:09
 * saíram 18:02:00 / 18:02:06 / 18:02:13 / 18:02:19 — SEIS SEGUNDOS entre eles.
 * Seis pipelines, meses no ar, e o escalonamento nunca tinha funcionado.
 *
 * ⚠️ Os testes afirmam INSTANTES ABSOLUTOS de propósito. Asserção que dependa
 * do fuso de quem roda o teste passaria no Mac (que está em -03:00) e deixaria
 * o bug da VM passar — é o jeito de escrever um teste que não mede nada.
 */
describe('timestamp "once" é hora local da clínica', () => {
  const TZ = 'America/Sao_Paulo'; // o que está no .env da VM; -03:00, sem DST

  it('15:04 em -03:00 é 18:04Z, não 15:04Z', () => {
    expect(parseNaiveInZone('2026-12-04T15:04:52', TZ)?.toISOString()).toBe(
      '2026-12-04T18:04:52.000Z',
    );
  });

  it('o escalonamento sobrevive: 3 horários guardam a distância entre si', () => {
    const t = ['09:00:28', '09:06:29', '09:15:05'].map((h) =>
      parseNaiveInZone(`2026-12-05T${h}`, TZ)!.getTime(),
    );
    expect((t[1] - t[0]) / 1000).toBe(361);
    expect((t[2] - t[1]) / 1000).toBe(516);
    // E nenhum deles cai no passado de quando foi agendado (12:00Z daquele dia).
    for (const ms of t) {
      expect(ms).toBeGreaterThan(Date.parse('2026-12-05T12:00:00Z'));
    }
  });

  it('atravessa a meia-noite local sem virar o dia errado', () => {
    expect(parseNaiveInZone('2026-12-05T23:30:00', TZ)?.toISOString()).toBe(
      '2026-12-06T02:30:00.000Z',
    );
  });

  it('respeita o fuso quando ele vem explícito no valor', () => {
    for (const v of ['2026-12-04T18:04:52Z', '2026-12-04T15:04:52-03:00']) {
      expect(parseNaiveInZone(v, TZ)?.toISOString()).toBe(
        '2026-12-04T18:04:52.000Z',
      );
    }
  });

  it('resolve DST onde existe, pelo instante e não pela data', () => {
    // Nova York: -05:00 em janeiro, -04:00 em julho.
    expect(
      parseNaiveInZone(
        '2026-01-15T12:00:00',
        'America/New_York',
      )?.toISOString(),
    ).toBe('2026-01-15T17:00:00.000Z');
    expect(
      parseNaiveInZone(
        '2026-07-15T12:00:00',
        'America/New_York',
      )?.toISOString(),
    ).toBe('2026-07-15T16:00:00.000Z');
  });

  it('devolve null para lixo, sem estourar', () => {
    for (const v of ['', 'amanhã', '2026-13-45T99:99:99']) {
      expect(parseNaiveInZone(v, TZ)).toBeNull();
    }
  });
});
