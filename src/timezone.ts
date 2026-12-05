/**
 * Check whether a timezone string is a valid IANA identifier
 * that Intl.DateTimeFormat can use.
 */
export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Return the given timezone if valid IANA, otherwise fall back to UTC.
 */
export function resolveTimezone(tz: string): string {
  return isValidTimezone(tz) ? tz : 'UTC';
}

/**
 * Convert a UTC ISO timestamp to a localized display string.
 * Uses the Intl API (no external dependencies).
 * Falls back to UTC if the timezone is invalid.
 */
export function formatLocalTime(utcIso: string, timezone: string): string {
  const date = new Date(utcIso);
  return date.toLocaleString('en-US', {
    timeZone: resolveTimezone(timezone),
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

/**
 * Um timestamp SEM fuso (`2026-12-05T09:00:28`) é hora local de `tz`, não do
 * processo.
 *
 * ⛔ POR QUE ISTO EXISTE, e o estrago que fez. O contrato das tasks `once`
 * sempre foi hora local — está escrito na própria ferramenta de agendamento:
 * `once: local timestamp like "2026-02-01T15:30:00" (no Z suffix!)`. Mas o
 * host fazia `new Date(valor)`, e para uma data-hora sem designador de fuso o
 * Node usa o fuso DO PROCESSO. A VM roda em `TZ=UTC`.
 *
 * Resultado, medido em 05/12/2026: todo envio escalonado dos pipelines da
 * clínica nascia TRÊS HORAS NO PASSADO e virava devido na mesma varredura do
 * scheduler. Os lembretes de 04/12 agendados para 15:01, 15:04, 15:07 e 15:09
 * saíram 18:02:00, 18:02:06, 18:02:13 e 18:02:19 — seis segundos entre eles,
 * no lugar de três a nove minutos. O escalonamento, que existe exatamente para
 * uma rajada de mensagens não parecer disparo de lista para a Meta, **nunca
 * funcionou** em nenhum dos seis pipelines que agendam `once`.
 *
 * O conserto é aqui e não nos scripts de propósito: são seis scripts hoje, e o
 * próximo a ser escrito repetiria o erro. O ramo `cron` já resolvia o fuso
 * certo (`CronExpressionParser` com `tz`); só o `once` não.
 *
 * Duas passadas por causa de horário de verão: a primeira estima o instante, a
 * segunda recalcula o deslocamento NAQUELE instante. (O Brasil não tem mais
 * DST, mas isto também roda para quem tiver.)
 */
export function parseNaiveInZone(valor: string, tz: string): Date | null {
  const temFuso = /(?:Z|[+-]\d{2}:?\d{2})$/.test(valor.trim());
  const base = temFuso ? Date.parse(valor) : Date.parse(valor.trim() + 'Z');
  if (isNaN(base)) return null;
  if (temFuso) return new Date(base);

  const zona = resolveTimezone(tz);
  let utc = base - deslocamentoEm(base, zona);
  utc = base - deslocamentoEm(utc, zona);
  return new Date(utc);
}

/** Quanto `tz` está à frente do UTC naquele instante, em ms. */
function deslocamentoEm(instante: number, tz: string): number {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(instante))
      .map((x) => [x.type, x.value]),
  );
  const comoSeUtc = Date.UTC(
    Number(p.year),
    Number(p.month) - 1,
    Number(p.day),
    Number(p.hour) % 24,
    Number(p.minute),
    Number(p.second),
  );
  return comoSeUtc - instante;
}
