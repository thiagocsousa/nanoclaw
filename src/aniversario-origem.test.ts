import { describe, expect, it } from 'vitest';

import { DM_ALLOWED_ORIGINS } from './ipc.js';

// A regra dura do grupo: só SCRIPT de template fixo fala com paciente. O core
// a implementa por allowlist de `origin`, e o `send_aniversario` é a primeira
// origem cuja lista de destinatários não vem de um atendimento marcado — vem
// de uma busca por data de nascimento.
describe('origem da felicitação de aniversário', () => {
  it('está autorizada a falar com paciente', () => {
    expect(DM_ALLOWED_ORIGINS.has('send_aniversario')).toBe(true);
  });

  // ⛔ O teste que importa de verdade: a allowlist é FECHADA. Se alguém
  // acrescentar uma origem nova sem passar por aqui, este teste cai e a
  // revisão acontece. Mensagem a paciente não pode entrar por descuido.
  it('a allowlist continua sendo exatamente estas oito origens', () => {
    expect([...DM_ALLOWED_ORIGINS].sort()).toEqual(
      [
        'lembrete_autoreply',
        'send_aniversario',
        'send_nota',
        'send_reminder',
        'send_retorno',
        'send_avaliacao',
        // Entrou em 11/12/2026: orientação PRÉ-operatória, texto da própria
        // Dra. Marina em `textos_pre_op.py`. Primeira origem cujo
        // destinatário vai passar por cirurgia — e a única em que o script
        // RECUSA mandar quando não há texto para aquele procedimento
        // (LASIK), em vez de mandar o texto parecido.
        'send_pre_op',
        // Entrou em 11/12/2026: orientação PÓS-operatória, na noite da
        // cirurgia. Mesmo desenho do pré-op — texto da médica, e recusa
        // quando não há texto para aquele procedimento.
        'send_pos_op',
      ].sort(),
    );
  });

  it('qualquer outra origem continua bloqueada', () => {
    for (const falsa of ['send_promocao', 'agente', 'aniversario', '']) {
      expect(DM_ALLOWED_ORIGINS.has(falsa)).toBe(false);
    }
  });
});
