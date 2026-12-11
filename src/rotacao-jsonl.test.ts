import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

import { ROTACAO_PADRAO, politicaDeRotacao } from './rotacao-jsonl.js';

const DIA = 24 * 60 * 60 * 1000;
const MB = 1024 * 1024;

/**
 * ⛔ O QUE ESTE TESTE EXISTE PARA PEGAR. Medido em 10/12/2026: o
 * `atendimento_sla.jsonl` estava com 81% do teto que dispara a poda e 70 dias
 * de histórico; a poda cortava para 48 HORAS e reescrevia no lugar. O CRM
 * (`crm_tabela.py`), que é o leitor de horizonte mais longo, perderia os 70
 * dias em silêncio — o log só diz "Rotated capture jsonl".
 *
 * A retenção de 48h não estava errada quando nasceu (01/10/2026): o único
 * leitor era o `sla_monitor.py`, com janela de 12 horas. Ficou errada quando o
 * arquivo ganhou leitor de meses e ninguém voltou à constante.
 */
describe('política de rotação por arquivo', () => {
  it('a linha do tempo do atendimento sobrevive a mais de um ano', () => {
    const p = politicaDeRotacao('atendimento_sla.jsonl');
    expect(p.retencaoMs).toBeGreaterThanOrEqual(400 * DIA);
    // O leitor mais longo hoje é o CRM, com 70 dias e crescendo.
    expect(p.retencaoMs).toBeGreaterThan(70 * DIA);
  });

  // ⚠️ `atendimento_dm_enviadas.jsonl` SAIU desta lista em 11/12/2026, e a
  // troca foi deliberada: ele deixou de ser só log de deduplicação quando o
  // resumo semanal passou a classificar o que cada pipeline mandou a partir
  // do `preview` dele. Este teste cobrava o estado antigo e falhou na
  // mudança — que é o que ele existe para fazer. Quem reclassificar um
  // arquivo tem de passar por aqui e dizer por quê.
  it('log de deduplicação continua em 48h', () => {
    expect(politicaDeRotacao('atendimento_bot_sent.jsonl')).toEqual(
      ROTACAO_PADRAO,
    );
    expect(ROTACAO_PADRAO.retencaoMs).toBe(48 * 60 * 60 * 1000);
  });

  // Quem tem leitor de horizonte longo precisa de retenção longa.
  it('as fontes do resumo semanal sobrevivem a mais de um ano', () => {
    for (const f of [
      'atendimento_sla.jsonl',
      'atendimento_dm_enviadas.jsonl',
    ]) {
      expect(politicaDeRotacao(f).retencaoMs, f).toBeGreaterThanOrEqual(
        400 * DIA,
      );
    }
  });

  it('arquivo desconhecido cai no padrão, não em retenção infinita', () => {
    const p = politicaDeRotacao('inventado.jsonl');
    expect(p).toEqual(ROTACAO_PADRAO);
    expect(p.retencaoMs).toBeLessThan(7 * DIA);
  });

  /**
   * ⚠️ A ARMADILHA QUE QUASE PEGUEI AO CONSERTAR. Minha primeira ideia foi
   * subir as duas constantes globais. Subir o teto de bytes junto seria pior
   * que não mexer: o teto é o GATILHO da poda, então teto alto em arquivo
   * pequeno significa que ele NUNCA poda e cresce para sempre. Um arquivo só
   * pode ter teto alto se também tiver retenção longa de propósito.
   */
  it('teto alto só existe junto de retenção longa', () => {
    for (const f of [
      'atendimento_sla.jsonl',
      'atendimento_bot_sent.jsonl',
      'atendimento_dm_enviadas.jsonl',
      'inventado.jsonl',
    ]) {
      const p = politicaDeRotacao(f);
      if (p.tetoBytes > 8 * MB) {
        expect(
          p.retencaoMs,
          `${f}: teto alto sem retenção longa`,
        ).toBeGreaterThan(30 * DIA);
      }
    }
  });

  // A poda é síncrona e reescreve o arquivo inteiro no loop de eventos: o teto
  // existe para isso não acontecer a cada 200 mensagens num arquivo grande.
  it('a linha do tempo tem gatilho folgado para não reescrever sem motivo', () => {
    expect(
      politicaDeRotacao('atendimento_sla.jsonl').tetoBytes,
    ).toBeGreaterThan(ROTACAO_PADRAO.tetoBytes);
  });
});

/**
 * ⛔ Todo arquivo que passa por `appendGroupJsonl` é podado. Um arquivo novo
 * entrando lá sem entrada própria herda 48h — o que é o certo para log de
 * deduplicação e DESTRUTIVO para qualquer coisa que alguém queira analisar
 * depois. Este teste não proíbe: ele garante que a lista dos que passam pela
 * poda seja exatamente a que foi revisada.
 *
 * ⚠️ SE ESTE TESTE QUEBRAR, é porque um arquivo novo passou a ser rotacionado.
 * O conserto NÃO é apagar a asserção: é decidir, para esse arquivo, se ele
 * ganha entrada própria em `POR_ARQUIVO` ou se 48h estão certas para ele — e
 * então acrescentar o nome aqui. Quem apaga a asserção devolve o sistema ao
 * estado de 10/12/2026, em que o horizonte do leitor e a retenção do arquivo
 * tinham deixado de conversar sem ninguém notar.
 */
describe('quem passa pela poda é só quem foi revisado', () => {
  it('os arquivos rotacionados são os três conhecidos', () => {
    const fonte = fs.readFileSync(
      path.join(import.meta.dirname, 'channels/whatsapp.ts'),
      'utf-8',
    );
    const arquivos = [
      ...fonte.matchAll(/appendGroupJsonl\([^,]+,\s*'([^']+)'/g),
    ].map((m) => m[1]);
    expect(new Set(arquivos)).toEqual(
      new Set([
        'atendimento_sla.jsonl',
        'atendimento_bot_sent.jsonl',
        'atendimento_dm_enviadas.jsonl',
      ]),
    );
  });
});
