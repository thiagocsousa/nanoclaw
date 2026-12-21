import { describe, expect, it } from 'vitest';

import {
  ENTRE_AVISOS_MS,
  SILENCIO_SUSPEITO_MS,
  avisoDeCapturaParada,
  textoDoAviso,
} from './vigia-captura.js';

const MIN = 60_000;
const AGORA = 1_000_000_000;
/** O limiar + 1 min, em minutos. Derivado, para a recalibração de
 * 21/12/2026 não quebrar testes que medem outra coisa. */
const UM_MIN_ALEM = SILENCIO_SUSPEITO_MS / MIN + 1;

const base = {
  agora: AGORA,
  observando: true,
  noExpediente: true,
  estado: { ultimaCaptura: AGORA - SILENCIO_SUSPEITO_MS - MIN },
};

describe('avisoDeCapturaParada', () => {
  it('avisa com silêncio além do limite, no expediente', () => {
    expect(avisoDeCapturaParada(base)?.minutos).toBe(UM_MIN_ALEM);
  });

  // ⚠️ O controle negativo que importa: a semana inteira passa sem alarme se a
  // captura estiver viva, e um alarme que toca sempre é um alarme ignorado.
  it('NÃO avisa com captura recente', () => {
    expect(
      avisoDeCapturaParada({
        ...base,
        estado: { ultimaCaptura: AGORA - 5 * MIN },
      }),
    ).toBeUndefined();
  });

  it('NÃO avisa fora do expediente: ninguém escreve de madrugada', () => {
    expect(
      avisoDeCapturaParada({ ...base, noExpediente: false }),
    ).toBeUndefined();
  });

  it('NÃO avisa com a observação desligada: não há o que vigiar', () => {
    expect(
      avisoDeCapturaParada({ ...base, observando: false }),
    ).toBeUndefined();
  });

  // Sem marca de captura o relógio não tem de onde correr. Avisar aqui seria
  // tocar na subida do processo, todo deploy.
  it('NÃO avisa sem marca de captura', () => {
    expect(avisoDeCapturaParada({ ...base, estado: {} })).toBeUndefined();
  });

  it('não repete o aviso dentro da janela', () => {
    expect(
      avisoDeCapturaParada({
        ...base,
        estado: { ...base.estado, ultimoAviso: AGORA - 10 * MIN },
      }),
    ).toBeUndefined();
  });

  it('volta a avisar depois da janela', () => {
    expect(
      avisoDeCapturaParada({
        ...base,
        estado: {
          ...base.estado,
          ultimoAviso: AGORA - ENTRE_AVISOS_MS - MIN,
        },
      })?.minutos,
    ).toBe(UM_MIN_ALEM);
  });
});

describe('textoDoAviso', () => {
  // ⚠️ O texto diz o FATO e entrega o julgamento ao humano. Afirmar "a captura
  // quebrou" mentiria toda vez que a clínica estivesse só parada.
  it('não afirma a causa', () => {
    const t = textoDoAviso(46);
    expect(t).toContain('46 min');
    expect(t).toContain('clínica parada ou captura quebrada');
    expect(t).not.toMatch(/a captura (quebrou|est[áa] quebrada)/i);
  });
});

// ---------------------------------------------------------------------------
// A RECALIBRAÇÃO de 21/12/2026. O limiar de 45 min disparava 11 vezes por dia
// útil durante um mês inteiro, inclusive em dias de tráfego perfeito, e foi
// isso que fez um apagão de dez dias passar despercebido na mesma DM.
// ---------------------------------------------------------------------------

describe('calibração do limiar', () => {
  it('fica ACIMA do p99 medido do intervalo entre DMs de paciente', () => {
    // p99 = 57 min, em 4.579 intervalos de 40 dias úteis saudáveis. Um limiar
    // abaixo disso dispara em dia normal por construção.
    const P99_MEDIDO_MIN = 57;
    expect(SILENCIO_SUSPEITO_MS / 60_000).toBeGreaterThan(P99_MEDIDO_MIN);
  });

  it('não silencia a ponto de perder o dia: no máximo meio expediente', () => {
    expect(SILENCIO_SUSPEITO_MS / 60_000).toBeLessThanOrEqual(240);
  });
});

describe('textoDoAviso com placar', () => {
  it('sem placar, mantém a dúvida honesta', () => {
    expect(textoDoAviso(200)).toContain('Pode ser');
  });

  it('com perda, afirma que não é só clínica parada', () => {
    const t = textoDoAviso(200, { legiveis: 3, perdidas: 40, janelaMin: 30 });
    expect(t).toContain('40');
    expect(t).toContain('não é só clínica parada');
    expect(t).not.toContain('Pode ser clínica parada ou captura quebrada');
  });

  it('com mensagem chegando e abrindo, aponta a clínica', () => {
    const t = textoDoAviso(200, { legiveis: 12, perdidas: 0, janelaMin: 30 });
    expect(t).toContain('o canal está íntegro');
    expect(t).toContain('Provavelmente é a clínica');
  });

  // ⛔ O caso que quase virou um alarme que tranquiliza errado: zero e zero é
  // o placar do socket mudo, que foi o estado medido na VM no dia do apagão.
  it('com zero e zero, NÃO afirma que o canal está íntegro', () => {
    const t = textoDoAviso(200, { legiveis: 0, perdidas: 0, janelaMin: 30 });
    expect(t).not.toContain('íntegro');
    expect(t).not.toContain('Provavelmente é a clínica');
    expect(t).toContain('não entregou evento nenhum');
    expect(t).toContain('conexão muda');
  });
});
