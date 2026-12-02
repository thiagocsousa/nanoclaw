import { describe, expect, it } from 'vitest';

import { avisoDeCapturaParada } from './vigia-captura.js';
import { capturaDeDmLigada } from './revisao-humana.js';

// CONTEXTO, 02/12/2026. O Thiago recebeu:
//
//   ⚠️ Observação sem captura
//   Nenhuma mensagem de paciente há 20365 min, dentro do expediente.
//
// 20365 min são 14,1 dias — exatamente o tempo desde 18/11, quando a Lara foi
// pausada comentando `DM_OBSERVACAO_FOLDER` e deixando `OBSERVACAO_FOLDERS`
// intacta de propósito. A vigia perguntava pela env ERRADA: concluía que a
// observação seguia ligada porque a trava de egresso continuava configurada.
//
// O alarme estava certo sobre o fato (ninguém capturou nada) e errado sobre a
// pergunta (não havia nada para capturar). Alarme falso é pior que alarme
// nenhum: ensina a ignorar o verdadeiro.
describe('as duas envs de observação não são a mesma pergunta', () => {
  it('a captura está DESLIGADA quando DM_OBSERVACAO_FOLDER está vazia', () => {
    // Independe de OBSERVACAO_FOLDERS: string vazia sai cedo na validação.
    expect(capturaDeDmLigada('')).toBe(false);
    expect(capturaDeDmLigada('   ')).toBe(false);
  });

  // ⛔ O teste que trava a regressão de 02/12: com a captura desligada, a
  // vigia NÃO avisa, por mais silêncio que haja e por mais que seja expediente.
  it('não avisa com a captura desligada, mesmo após 14 dias de silêncio', () => {
    const agora = Date.now();
    expect(
      avisoDeCapturaParada({
        agora,
        observando: capturaDeDmLigada(''),
        noExpediente: true,
        estado: { ultimaCaptura: agora - 20365 * 60 * 1000 },
      }),
    ).toBeUndefined();
  });

  it('com a captura ligada, o mesmo silêncio avisa — e com o número exato', () => {
    const agora = Date.now();
    const aviso = avisoDeCapturaParada({
      agora,
      observando: true,
      noExpediente: true,
      estado: { ultimaCaptura: agora - 20365 * 60 * 1000 },
    });
    expect(aviso?.minutos).toBe(20365);
  });

  it('nem avisa fora do expediente, com a captura ligada', () => {
    const agora = Date.now();
    expect(
      avisoDeCapturaParada({
        agora,
        observando: true,
        noExpediente: false,
        estado: { ultimaCaptura: agora - 20365 * 60 * 1000 },
      }),
    ).toBeUndefined();
  });
});
