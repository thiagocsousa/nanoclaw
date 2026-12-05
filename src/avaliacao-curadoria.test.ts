import { readdirSync, readFileSync } from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * A avaliação pós-consulta é o pipeline onde a escolha humana FICA, por decisão
 * do Thiago em 05/12/2026: em 44 respostas a Marina nunca disse "todos" e disse
 * "Nenhum" duas vezes. Pedir avaliação no Google a quem saiu insatisfeito é o
 * que essa curadoria evita — então o que se cobra aqui não é que ela envie
 * sozinha, e sim que a lista chegue e a resposta dela não seja descartada.
 */
const SCRIPTS = path.join(
  import.meta.dirname,
  '..',
  'groups',
  'whatsapp_marina',
  'scripts',
);
const fonte = (nome: string) => readFileSync(path.join(SCRIPTS, nome), 'utf-8');

describe('avaliação pós-consulta', () => {
  it('nenhum coletor adivinha o 9º dígito do celular', () => {
    // ⛔ Este corte RODOU 44 vezes em produção no coletor de avaliação, ao
    // contrário do caso irmão no retorno anual, que quase não rodava.
    for (const nome of ['avaliacao_coletar.py', 'retorno_anual.py']) {
      const src = fonte(nome);
      const corpo = src.slice(src.indexOf('def clean_phone'));
      const cleanPhone = corpo.slice(0, corpo.indexOf('\ndef '));
      expect(cleanPhone, nome).not.toMatch(/digits\[:4\]\s*\+\s*digits\[5:\]/);
      expect(cleanPhone, nome).not.toMatch(/==\s*13/);
    }
  });

  it('a lista é postada pelo script, não redigida pelo agente', () => {
    const src = fonte('avaliacao_coletar.py');
    expect(src).toContain('avisa_grupo');
    expect(src).not.toMatch(/"wakeAgent":\s*True/);
  });

  it('cobra a lista abandonada ANTES de sobrescrever o pending', () => {
    // Depois do write não há mais como saber quem ficou de fora.
    const src = fonte('avaliacao_coletar.py');
    const cobra = src.indexOf('cobra_lista_abandonada(chat_jid');
    const escreve = src.indexOf('PENDING_FILE.write_text');
    expect(cobra).toBeGreaterThan(0);
    expect(cobra).toBeLessThan(escreve);
  });

  it('a janela não volta a ser comparação de hora de relógio', () => {
    // `now.hour - hour_captured` não atravessa meia-noite e tem granularidade
    // de hora — e com seis listas por dia era o que descartava a resposta.
    const src = fonte('send_avaliacoes_batch.py');
    // Comentário pode citar o bug antigo; o que não pode voltar é a LEITURA
    // do campo e a aritmética de `.hour`.
    expect(src).not.toContain('pending.get("hour_captured")');
    expect(src).not.toMatch(/now_local_hour\s*-\s*hour_captured/);
    expect(src.slice(src.indexOf('def main()'))).toContain('VALIDADE_S');
  });

  it('nenhum envio é agendado fora de hora civil', () => {
    for (const nome of ['send_avaliacoes_batch.py', 'send_retornos_batch.py']) {
      // ⚠️ `toContain('horario_civil_de_envio')` NÃO serve: o import e o
      // docstring citam o nome, então a guarda passava mesmo com a chamada
      // removida. O que importa é a base do agendamento SER a função.
      expect(fonte(nome), nome).toMatch(
        /\bbase(_time)?\s*=\s*horario_civil_de_envio\(/,
      );
    }
  });

  // ⛔ Uma tabela de feriados só. Esta pasta TEM mount comum, então duas
  // cópias não têm desculpa — e tabela de feriados duplicada é a que fica
  // meio atualizada.
  it('a tabela de feriados existe em exatamente um arquivo', () => {
    const comFeriado = readdirSync(SCRIPTS)
      .filter((f) => f.endsWith('.py'))
      .filter((f) => fonte(f).includes('date(2026, 12, 25)'));
    expect(comFeriado).toEqual(['janela_envio.py']);
  });
});
