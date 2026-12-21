import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ O `receita_id` É GRAVADO ANTES DO PDF E DA ENTREGA.
 *
 * ## O incidente, 21/12/2026
 *
 * Uma nota foi emitida — nº 3548, DPS 71, chave confirmada na API nacional — e o
 * registro NÃO. O `emitidas.add()` mexia só na memória e a gravação acontecia no
 * FIM do `main()`, depois de gerar o PDF e agendar a entrega. O
 * `write_ipc_task` levantou `PermissionError`, o processo morreu, e a nota ficou
 * emitida e invisível ao controle: reapareceria na lista do dia seguinte,
 * convidando alguém a emitir a segunda.
 *
 * Foi preciso consultar a API da prefeitura, nota por nota, para descobrir se
 * tinha saído.
 *
 * ## A regra
 *
 * Depois que a prefeitura confirma, a nota EXISTE. Tudo o que vem depois — PDF,
 * entrega, resumo — é recuperável à mão; o registro ausente não é, porque o
 * sintoma dele é uma emissão em duplicidade que ninguém vê chegando.
 *
 * ⚠️ Teste de LEITURA do fonte, e de propósito: provar isto com comportamento
 * exigiria emitir uma nota de verdade contra a prefeitura.
 */
const FONTE = fs.readFileSync(
  path.join(
    process.cwd(),
    'groups/whatsapp_atendimento-dra-marina/scripts/nfse_emitir_pipeline.py',
  ),
  'utf-8',
);

describe('a ordem de gravação da NFS-e', () => {
  it('grava o receita_id imediatamente depois de confirmar', () => {
    const add = FONTE.indexOf('emitidas.add(str(x["receita_id"]))');
    expect(add, 'o `add` sumiu').toBeGreaterThan(-1);
    const persiste = FONTE.indexOf('persiste_emitidas(emitidas)', add);
    expect(persiste, 'não persiste depois do add').toBeGreaterThan(add);
    // ⛔ ANTES do PDF: o trecho entre os dois não pode conter geração de PDF nem
    // agendamento de entrega.
    const entre = FONTE.slice(add, persiste);
    for (const depois of [
      'pdf_name',
      'danfse_pdf',
      'write_ipc_task',
      'ENTREGAS_DIR',
    ])
      expect(entre, `${depois} ficou ANTES do registro`).not.toContain(depois);
  });

  // ⚠️ Gravar N vezes em vez de uma aumenta a chance de escrita partida: um
  // crash no meio de um `write_text` direto truncaria o arquivo e perderia as 95
  // notas anteriores — estrago maior que o problema original.
  it('a gravação é atômica (tmp + replace)', () => {
    const i = FONTE.indexOf('def persiste_emitidas(');
    expect(i, 'o helper sumiu').toBeGreaterThan(-1);
    const corpo = FONTE.slice(i, FONTE.indexOf('\ndef ', i + 10));
    expect(corpo).toContain('.tmp');
    expect(corpo).toMatch(/tmp\.replace\(EMITIDAS_FILE\)/);
    // E NÃO escreve direto no arquivo final.
    expect(corpo).not.toMatch(/EMITIDAS_FILE\.write_text/);
  });

  // ⛔ Ninguém mais pode escrever no arquivo por fora do helper: era assim que a
  // gravação única do fim existia, e é o que a regra acima proíbe.
  it('só o helper escreve o arquivo', () => {
    const escritas = [...FONTE.matchAll(/EMITIDAS_FILE\.write_text/g)];
    expect(escritas, 'escrita direta fora do helper').toHaveLength(0);
  });
});
