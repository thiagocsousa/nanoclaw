import fs from 'fs';
import path from 'path';

import { describe, expect, it } from 'vitest';

/**
 * ⛔ A normalização de telefone (`chave`) é COPIADA entre os scripts do CRM, e
 * as cópias têm de ser idênticas.
 *
 * `55 + DDD + 8 últimos dígitos` existe porque metade dos cadastros tem o 9º
 * dígito e metade não: comparar a string crua racha a MESMA pessoa em duas
 * linhas. Uma cópia que "melhore" a regra e outra não é o funil contando o
 * mesmo lead duas vezes num script e uma no outro — sem nada explodir, e sem
 * ninguém perceber, porque os dois números continuam plausíveis.
 *
 * Esta classe de erro já aconteceu neste projeto: `clean_phone` arrancava o 9º
 * dígito em `retorno_anual.py` e em `avaliacao_coletar.py`, e o segundo rodou
 * 44 vezes em produção antes de alguém notar.
 *
 * ⚠️ Por que cópia e não módulo: o container monta só `/workspace/group`, e
 * mesmo dentro de uma pasta a escolha aqui foi deliberada — um módulo novo que
 * só o script mais recente importasse daria QUATRO definições onde havia três.
 * O risco real nunca foi a duplicação, foi divergir em silêncio, e é isso que
 * este teste cobra. Quem quiser unificar de verdade tem de converter os
 * quatro, e os três antigos rodam em cron de produção.
 */
const PASTA = path.join(
  process.cwd(),
  'groups/whatsapp_atendimento-dra-marina/scripts',
);
const COPIAS = [
  'crm_tabela.py',
  'crm_fila.py',
  'crm_sinais.py',
  'crm_origem.py',
  // ⚠️ QUINTA, de 21/12/2026: o pipeline de NFS-e passou a marcar quem PEDIU a
  // nota, e casar pedido com nota pendente é casar telefone — mesma função,
  // mesmo motivo de sempre (metade dos cadastros tem o 9º dígito e metade não).
  'nfse_coletar_pipeline.py',
];

/** O corpo de `def chave(...)`, sem docstring nem comentário. */
function corpoDaChave(arquivo: string): string[] {
  const fonte = fs.readFileSync(path.join(PASTA, arquivo), 'utf-8');
  const inicio = fonte.indexOf('def chave(');
  expect(inicio, `${arquivo}: não tem def chave`).toBeGreaterThan(-1);
  const resto = fonte.slice(inicio);
  // Até a próxima definição de topo.
  const fim = resto.search(/\ndef |\nclass |\n[A-Z_]+ = /);
  const bloco = fim > 0 ? resto.slice(0, fim) : resto;
  return bloco
    .replace(/"""[\s\S]*?"""/g, '') // docstring fora
    .split('\n')
    .map((l) => l.replace(/\s+#.*$/, '').trimEnd())
    .filter((l) => l.trim() && !l.trim().startsWith('#'));
}

describe('chave(): as cópias do CRM são idênticas', () => {
  it('todos os quatro scripts definem a mesma função', () => {
    const [primeiro, ...outros] = COPIAS;
    const referencia = corpoDaChave(primeiro);
    for (const arquivo of outros) {
      expect(
        corpoDaChave(arquivo),
        `${arquivo} divergiu de ${primeiro}`,
      ).toEqual(referencia);
    }
  });

  // ⛔ O 9º dígito NÃO pode ser arrancado nem adivinhado: a regra é pegar os 8
  // últimos, que é o que faz 12 e 13 dígitos do mesmo celular baterem.
  it('a regra continua sendo DDD + os 8 últimos dígitos', () => {
    const corpo = corpoDaChave(COPIAS[0]).join('\n');
    expect(corpo).toContain('d[2:4]');
    expect(corpo).toContain('d[-8:]');
  });
});
