import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ NÚMERO SEM WHATSAPP NÃO RECEBE "sent".
 *
 * Até 11/12/2026, quando `onWhatsApp` respondia que o número NÃO existe,
 * `resolveWaJid` registrava um WARN e devolvia o jid original: o socket
 * aceitava, o log dizia "Message sent", e ninguém recebia. É o modo de falha
 * mais caro do sistema porque é invisível — sem erro, sem bounce, e a clínica
 * só descobre quando o paciente reclama que não foi avisado.
 *
 * O caso real: cadastro com telefone de 8 dígitos, sem o 9º. O resolver existe
 * para consertar isso, e conserta quando o número existe; quando não existe,
 * mandava para o vazio.
 *
 * Pedido do Thiago: verificar o 9º dígito em TODOS os pipelines. O conserto
 * fica aqui, no egresso único, e não em cada script — um lugar, todos os
 * pipelines.
 */
const FONTE = fs.readFileSync(
  path.join(process.cwd(), 'src/channels/whatsapp.ts'),
  'utf-8',
);
const RESOLVER = FONTE.slice(
  FONTE.indexOf('private async resolveWaJid'),
  FONTE.indexOf('async sendDocument('),
);

describe('resolveWaJid', () => {
  it('pode devolver null — é o que permite recusar', () => {
    expect(FONTE).toContain(
      'private async resolveWaJid(jid: string): Promise<string | null>',
    );
  });

  it('resposta definitiva de "não existe" vira recusa', () => {
    expect(RESOLVER).toMatch(/results\.length > 0[\s\S]{0,400}return null/);
  });

  // ⚠️ A distinção que é o coração do conserto: recusar no DESCONHECIDO
  // trocaria uma falha invisível por outra — pipelines parariam num soluço de
  // rede e ninguém veria.
  it('falha de rede NÃO bloqueia: segue com o jid original', () => {
    const cat = RESOLVER.slice(RESOLVER.indexOf('} catch (err)'));
    expect(cat).toContain('return jid');
    expect(cat).not.toContain('return null');
  });

  // ⛔ Inventar o 9º dígito produz um número válido de OUTRA PESSOA.
  it('não adivinha o 9º dígito em lugar nenhum do canal', () => {
    expect(FONTE).not.toMatch(/['"]9['"]\s*\+\s*\w*(numero|number|phone)/i);
  });
});

describe('os três egressos tratam o null', () => {
  it.each([
    ["return 'recusado';", 'sendMessage devolve recusado'],
    ['if (!target) return; // número sem WhatsApp', 'sendDocument retorna'],
    ['if (!target) continue; // número sem WhatsApp', 'a fila pula o item'],
  ])('%s', (trecho) => {
    expect(FONTE).toContain(trecho);
  });

  // Se um quarto egresso aparecer, o compilador obriga a tratar — mas a
  // contagem aqui avisa que ele existe e precisa de revisão.
  it('continuam sendo três chamadas ao resolver', () => {
    const n = FONTE.match(/await this\.resolveWaJid\(/g)?.length;
    expect(n, 'egresso novo: confira como ele trata o null').toBe(3);
  });
});
